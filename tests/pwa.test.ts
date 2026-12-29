import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { createApp } from '../server/app.ts';

describe('installable web app', () => {
  it('declares a manifest whose icons exist', () => {
    const manifest = JSON.parse(readFileSync('public/manifest.webmanifest', 'utf8'));
    expect(manifest).toMatchObject({ name: 'SillyNexus', start_url: '/', display: 'standalone' });
    for (const icon of manifest.icons) expect(existsSync(`public${icon.src}`), icon.src).toBe(true);
    expect(manifest.icons.some((i: { purpose: string; sizes: string }) => i.purpose === 'maskable' && i.sizes === '512x512')).toBe(true);
    const html = readFileSync('index.html', 'utf8');
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest" />');
    expect(html).toContain('<link rel="apple-touch-icon" href="/apple-touch-icon.png" />');
  });

  it('serves the manifest with its type and without a session, and registers no service worker', async () => {
    const server = createApp({ distDir: 'public', passphrase: 'a long test passphrase' });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const r = await fetch(`${origin}/manifest.webmanifest`);
      expect(r.status).toBe(200);
      expect(r.headers.get('content-type')).toMatch(/^application\/manifest\+json/);
      expect(r.headers.get('cache-control')).toBe('no-cache');
    } finally {
      server.closeAllConnections();
      server.close();
    }
    // A caching service worker would keep serving an old build after an update.
    expect(readFileSync('src/main.tsx', 'utf8')).not.toContain('serviceWorker');
  });

  it('sends its own files compressed to browsers that ask for it, and only what changed on the next visit', async () => {
    const dist = mkdtempSync(join(tmpdir(), 'sn-dist-')), page = `<!doctype html>${'<p>Rain over the harbor.</p>'.repeat(200)}`, code = 'export const words = "the same words again and again";\n'.repeat(500);
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), page);
    writeFileSync(join(dist, 'assets', 'app.js'), code);
    writeFileSync(join(dist, 'cover.png'), Buffer.alloc(5000, 7));
    const server = createApp({ distDir: dist });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const get = (path: string, headers: Record<string, string> = {}, method = 'GET') => new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      request({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method, headers }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(parts) }));
      }).on('error', reject).end();
    });
    try {
      const small = await get('/assets/app.js', { 'accept-encoding': 'br, gzip, deflate' });
      expect(small.headers).toMatchObject({ 'content-encoding': 'gzip', vary: 'accept-encoding', 'content-length': String(small.body.length), 'cache-control': 'public, max-age=31536000, immutable' });
      expect(small.body.length).toBeLessThan(code.length / 10);
      expect(gunzipSync(small.body).toString()).toBe(code);
      for (const accept of ['', 'br', 'gzip;q=0, br']) {
        const whole = await get('/assets/app.js', accept ? { 'accept-encoding': accept } : {});
        expect(whole.headers['content-encoding'], accept).toBeUndefined();
        expect(whole.headers.vary, accept).toBe('accept-encoding');
        expect(whole.body.toString(), accept).toBe(code);
      }
      const image = await get('/cover.png', { 'accept-encoding': 'gzip' });
      expect([image.headers['content-encoding'], image.headers.vary, image.body.length]).toEqual([undefined, undefined, 5000]);
      expect((await get('/', { 'accept-encoding': 'gzip' }, 'HEAD')).body).toHaveLength(0);

      // The page itself is asked for on every visit.
      const first = await get('/', { 'accept-encoding': 'gzip' }), tag = first.headers.etag!;
      const again = await get('/', { 'accept-encoding': 'gzip', 'if-none-match': tag });
      expect([again.status, again.body.length, again.headers.etag]).toEqual([304, 0, tag]);
      // After an update it is a new one, also in the compressed form that was kept.
      writeFileSync(join(dist, 'index.html'), page.replaceAll('Rain', 'Snow'));
      utimesSync(join(dist, 'index.html'), new Date(), new Date(Date.now() + 5000));
      const updated = await get('/', { 'accept-encoding': 'gzip', 'if-none-match': tag });
      expect(updated.status).toBe(200);
      expect(gunzipSync(updated.body).toString()).toContain('Snow over the harbor.');
      expect((await get('/missing.js')).status).toBe(404);
    } finally {
      server.closeAllConnections();
      server.close();
      rmSync(dist, { recursive: true, force: true });
    }
  });
});
