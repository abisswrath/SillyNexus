import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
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
});
