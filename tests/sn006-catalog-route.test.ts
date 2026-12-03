import { describe, it, expect } from 'vitest';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { once } from 'node:events';
import { createApp } from '../server/app.ts';

async function start(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function stop(server: Server) {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('authenticated model catalogue route', () => {
  it('requires a session and same origin, forwards the typed key and never echoes it', async () => {
    let fetched = 0;
    let authorization = '';
    const provider = createServer((req, res) => {
      fetched++;
      authorization = req.headers.authorization ?? '';
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'm', context_length: 32000 }] }));
    });
    const upstream = await start(provider);
    const app = createApp({ passphrase: 'synthetic-catalog-passphrase' });
    const base = await start(app);
    const post = (path: string, value: unknown, cookie = '', origin = base, contentType = 'application/json') => fetch(base + path, {
      method: 'POST', headers: { origin, 'content-type': contentType, cookie }, body: JSON.stringify(value),
    });
    try {
      const body = { baseUrl: `${upstream}/v1`, apiKey: 'synthetic-catalog-key' };
      expect((await post('/api/models', body)).status).toBe(401);
      expect(fetched).toBe(0);
      const login = await post('/api/login', { passphrase: 'synthetic-catalog-passphrase' });
      const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
      expect((await post('/api/models', body, cookie, 'https://not-this-app.invalid')).status).toBe(403);
      expect((await post('/api/models', body, cookie, base, 'text/plain')).status).toBe(415);
      expect(fetched).toBe(0);
      const response = await post('/api/models', body, cookie);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).toContain('"id":"m"');
      expect(text).not.toContain('synthetic-catalog-key');
      expect(authorization).toBe('Bearer synthetic-catalog-key');
      expect(fetched).toBe(1);
    } finally { await stop(app); await stop(provider); }
  });
});
