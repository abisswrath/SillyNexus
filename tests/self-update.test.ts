import { afterEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compareVersions, createUpdater, UPDATE_MARKER } from '../server/update.ts';
import { createApp } from '../server/app.ts';

const dirs: string[] = [];
const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); }
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function appDir(): Promise<string> {
  const d = await mkdtemp(join(tmpdir(), 'sn-update-test-'));
  dirs.push(d);
  await writeFile(join(d, 'package.json'), JSON.stringify({ name: 'sillynexus', version: '0.1.0' }));
  await mkdir(join(d, 'data'));
  await writeFile(join(d, 'data', 'library.json'), 'mine');
  await writeFile(join(d, '.env.local'), 'NANOGPT_API_KEY=secret');
  await writeFile(join(d, 'old.txt'), 'old');
  return d;
}

/** A fake GitHub: the release endpoint, then a redirect to the tarball. */
function fakeGitHub(release: Record<string, unknown> | null) {
  const calls: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/releases/latest')) return release ? Response.json(release) : new Response('{}', { status: 404 });
    if (url.endsWith('/tarball/v0.2.0')) return new Response(null, { status: 302, headers: { location: 'https://codeload.github.com/x/y/tar.gz/v0.2.0' } });
    if (url.startsWith('https://codeload.github.com/')) return new Response('archive-bytes');
    return new Response('nope', { status: 500 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

const RELEASE = { tag_name: 'v0.2.0', body: 'Notes', html_url: 'https://github.com/x/y/releases/tag/v0.2.0', published_at: '2026-12-03T00:00:00Z', tarball_url: 'https://api.github.com/repos/x/y/tarball/v0.2.0' };

describe('self-update', () => {
  it('compares versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('v0.2.0', '0.2')).toBe(0);
    expect(compareVersions('0.1.0', '0.2.0-beta')).toBe(-1);
  });

  it('reports a newer release and caches the answer', async () => {
    const gh = fakeGitHub(RELEASE);
    const u = createUpdater({ appDir: await appDir(), currentVersion: '0.1.0', repo: 'x/y', launcher: true, fetchImpl: gh.fetchImpl });
    const s = await u.check();
    expect(s).toMatchObject({ ok: true, current: '0.1.0', latest: '0.2.0', newer: true, canInstall: true, installNote: null, notes: 'Notes' });
    await u.check();
    await u.check(true);
    expect(gh.calls).toHaveLength(1);
  });

  it('explains why installing is unavailable without the launcher, and reports no release', async () => {
    const u = createUpdater({ appDir: await appDir(), currentVersion: '0.1.0', launcher: false, fetchImpl: fakeGitHub(RELEASE).fetchImpl });
    expect(await u.check()).toMatchObject({ newer: true, canInstall: false, installNote: expect.stringContaining('Start SillyNexus.bat') });
    const none = createUpdater({ appDir: await appDir(), currentVersion: '0.1.0', launcher: true, fetchImpl: fakeGitHub(null).fetchImpl });
    expect(await none.check()).toMatchObject({ ok: false, code: 'update_unavailable' });
  });

  it('installs over the app folder, keeps data and keys, and asks for a restart', async () => {
    const dir = await appDir();
    let restarted = false;
    const u = createUpdater({
      appDir: dir, currentVersion: '0.1.0', repo: 'x/y', launcher: true, fetchImpl: fakeGitHub(RELEASE).fetchImpl,
      extract: async (archive, into) => {
        expect(await readFile(archive, 'utf8')).toBe('archive-bytes');
        await writeFile(join(into, 'package.json'), JSON.stringify({ name: 'sillynexus', version: '0.2.0' }));
        await writeFile(join(into, 'new.txt'), 'new');
        await mkdir(join(into, 'data'));
        await writeFile(join(into, 'data', 'library.json'), 'theirs');
        await writeFile(join(into, '.env.local'), 'overwritten');
      },
      onInstalled: () => { restarted = true; },
    });
    expect(await u.install()).toEqual({ ok: true, version: '0.2.0', restarting: true });
    expect(JSON.parse(await readFile(join(dir, 'package.json'), 'utf8')).version).toBe('0.2.0');
    expect(await readFile(join(dir, 'new.txt'), 'utf8')).toBe('new');
    expect(await readFile(join(dir, 'data', 'library.json'), 'utf8')).toBe('mine');
    expect(await readFile(join(dir, '.env.local'), 'utf8')).toBe('NANOGPT_API_KEY=secret');
    expect(existsSync(join(dir, UPDATE_MARKER))).toBe(true);
    await new Promise((r) => setTimeout(r, 1200));
    expect(restarted).toBe(true);
  });

  it('refuses a download that is not the expected release', async () => {
    const dir = await appDir();
    const u = createUpdater({
      appDir: dir, currentVersion: '0.1.0', launcher: true, fetchImpl: fakeGitHub(RELEASE).fetchImpl,
      extract: async (_a, into) => { await writeFile(join(into, 'package.json'), JSON.stringify({ name: 'something-else', version: '0.2.0' })); },
      onInstalled: () => { throw new Error('must not restart'); },
    });
    expect(await u.install()).toMatchObject({ ok: false, code: 'update_failed' });
    expect(existsSync(join(dir, UPDATE_MARKER))).toBe(false);
    expect(await readFile(join(dir, 'old.txt'), 'utf8')).toBe('old');
  });

  it('serves the version and the update check, and installs only for same-origin requests', async () => {
    const updater = createUpdater({ appDir: await appDir(), currentVersion: '0.1.0', launcher: false, fetchImpl: fakeGitHub(RELEASE).fetchImpl });
    const server = createApp({ distDir: 'dist', version: '0.1.0', updater });
    servers.push(server);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const health = await (await fetch(`${origin}/api/health`, { headers: { origin } })).json();
    expect(health).toMatchObject({ version: '0.1.0', updates: true });
    expect(await (await fetch(`${origin}/api/update`, { headers: { origin } })).json()).toMatchObject({ latest: '0.2.0', newer: true });
    expect((await fetch(`${origin}/api/update`, { method: 'POST', headers: { origin: 'https://evil.example' } })).status).toBe(403);
    // Without the launcher the server cannot restart itself, so installing is refused.
    expect((await fetch(`${origin}/api/update`, { method: 'POST', headers: { origin } })).status).toBe(409);
  });

  it('disables in-app installation inside Docker with a Docker update note even if launcher is set', async () => {
    const u = createUpdater({ appDir: await appDir(), currentVersion: '0.1.0', launcher: true, docker: true, fetchImpl: fakeGitHub(RELEASE).fetchImpl });
    expect(await u.check()).toMatchObject({ newer: true, canInstall: false, installNote: expect.stringContaining('docker compose pull') });
    expect(await u.install()).toMatchObject({ ok: false, code: 'update_unavailable', message: expect.stringContaining('Docker') });
  });
});
