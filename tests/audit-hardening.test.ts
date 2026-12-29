import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { chmod, mkdtemp, open, readdir, readFile, rm, stat, utimes, writeFile, mkdir } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { atomicWriteFile } from '../server/fsStore.ts';
import { createRemoteControl, type RemoteDeps } from '../server/remote.ts';
import { createLocalStoryController, createMemoryLocalStoryBackend, type PlainStoryRemote } from '../src/core/localStories.ts';
import { createMasterVault } from '../src/core/masterVault.ts';
import { runArchitectTurn, DEFAULT_ARCHITECT_PERMISSIONS } from '../src/core/storyArchitect.ts';
import { DEFAULT_PLAY_STYLE } from '../src/core/playStyle.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { createSampleStory } from './fixtures.ts';

const servers: Server[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 40 });
});

async function startApp(opts: Parameters<typeof createApp>[0] = {}): Promise<{ base: string; dir: string }> {
  const dir = await mkdtemp(join(tmpdir(), 'sn-audit-'));
  dirs.push(dir);
  const app = createApp({ dataDir: dir, ...opts });
  servers.push(app);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  return { base: `http://127.0.0.1:${(app.address() as AddressInfo).port}`, dir };
}

describe('Phase 0 audit hardening', () => {
  it('blocks proxied remote clients (Tailscale/cloudflared forwarding headers) from querying localhost endpoints', async () => {
    const { base } = await startApp({ noAuth: true });
    const res = await fetch(`${base}/api/models`, {
      method: 'POST',
      headers: {
        origin: base,
        'content-type': 'application/json',
        'x-forwarded-for': '100.64.0.9',
      },
      body: JSON.stringify({ baseUrl: 'http://127.0.0.1:11434/v1' }),
    });
    expect(res.status).toBe(403);
    const j = await res.json() as { error?: { code?: string } };
    expect(j.error?.code).toBe('forbidden');
  });

  it('redacts server metadata and customKeyUrl from /api/health until authenticated', async () => {
    const pass = 'long-audit-passphrase-123';
    const { base } = await startApp({
      passphrase: pass,
      version: '0.10.0',
      serverApiKey: 'sk-test-secret-key',
      customApiKey: 'sk-custom-secret-key',
      customBaseUrl: 'http://192.168.1.99:11434/v1',
    });
    const unauth = await (await fetch(`${base}/api/health`)).json() as Record<string, unknown>;
    expect(unauth).toEqual({ ok: true, auth: 'required', session: false });
    expect(unauth.customKeyUrl).toBeUndefined();
    expect(unauth.serverKey).toBeUndefined();
    expect(unauth.version).toBeUndefined();

    const login = await fetch(`${base}/api/login`, {
      method: 'POST',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ passphrase: pass }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    const authed = await (await fetch(`${base}/api/health`, { headers: { cookie } })).json() as Record<string, unknown>;
    expect(authed).toMatchObject({ ok: true, auth: 'required', session: true, serverKey: true, customKeyUrl: 'http://192.168.1.99:11434/v1', version: '0.10.0' });
  });

  it('persists remote settings in one atomic persistMany batch when provided', async () => {
    const batches: ReadonlyArray<readonly [string, string | undefined]>[] = [];
    const d: RemoteDeps = {
      appPort: 5173, bindHost: '127.0.0.1', manualHosts: [], running: { lanPort: null, tailscaleHost: null },
      passphraseSet: false, launcher: false, lanCertAddresses: [], lanFingerprint: null, tailscale: null,
      persist: async () => { throw new Error('should use persistMany'); },
      persistMany: async (entries) => { batches.push(entries); },
      envOverrides: [], restart: () => {}, addresses: () => ['192.168.1.20'],
    };
    const rc = createRemoteControl(d);
    const r = await rc.apply({ lan: true, noAuth: true });
    expect(r.ok).toBe(true);
    expect(batches).toHaveLength(1);
    expect(Object.fromEntries(batches[0]!)).toMatchObject({ SILLYNEXUS_LAN: 'on', SILLYNEXUS_NO_AUTH: 'on' });
  });

  it('reloads an already-open passwordless story via reloadOpen() and never clobbers 409 conflicts silently', async () => {
    const now = Date.now();
    const s1 = { ...createSampleStory(false), id: 's-conflict', title: 'Local v1', updatedAt: now };
    const serverStory = { ...s1, title: 'Server v2', updatedAt: now + 60_000 };
    const remote: PlainStoryRemote = {
      listPlainStories: async () => ({ ok: true, stories: [{ id: s1.id, title: serverStory.title, createdAt: 1, updatedAt: serverStory.updatedAt, turns: 0 }], deleted: [] }),
      getPlainStory: async () => ({ ok: true, story: serverStory }),
      putPlainStory: async (_id, st) => {
        const u = (st as { updatedAt: number }).updatedAt;
        return u < serverStory.updatedAt ? { ok: false, status: 409, message: 'stale' } : { ok: true, updatedAt: u };
      },
      deletePlainStory: async () => ({ ok: true }),
      missingPlainMedia: async () => ({ ok: true, missing: [] }),
      putPlainMedia: async () => true,
      getPlainMedia: async () => null,
    };
    const ctl = createLocalStoryController({ backend: createMemoryLocalStoryBackend(), remote, saveDelayMs: 5 });
    await ctl.start();
    await ctl.create(s1, [], true);
    // Edit locally before remote sync runs, then enable remote so flush hits 409
    const open = ctl.getSnapshot().open!;
    ctl.update(open.epoch, { ...open.story, title: 'My local unsynced edit', updatedAt: now + 1000 });
    ctl.setRemote(true);
    await ctl.flush();
    await vi.waitFor(() => expect(ctl.getSnapshot().open?.newer).toBe(true));

    // Next background sync must NOT overwrite local edits silently
    await ctl.sync();
    expect(ctl.getSnapshot().open?.story.title).toBe('My local unsynced edit');
    expect(ctl.getSnapshot().open?.newer).toBe(true);

    // Explicit reloadOpen() pulls the newer server version even though the story is already open
    const reloaded = await ctl.reloadOpen();
    expect(reloaded.ok).toBe(true);
    expect(ctl.getSnapshot().open?.story.title).toBe('Server v2');
    expect(ctl.getSnapshot().open?.newer).toBe(false);
  });

  it('sweeps old orphan plain media blobs on story save while keeping recent ones', async () => {
    const { base, dir } = await startApp({ noAuth: true });
    const s = { ...createSampleStory(false), id: 's-gc', updatedAt: Date.now() };
    const mediaDir = join(dir, 'plain', 's-gc.media');
    await mkdir(mediaDir, { recursive: true });
    const oldId = '1'.repeat(32);
    const freshId = '2'.repeat(32);
    const oldPath = join(mediaDir, `${oldId}.bin`);
    const freshPath = join(mediaDir, `${freshId}.bin`);
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await writeFile(oldPath, png);
    await writeFile(freshPath, png);
    const oldTime = new Date(Date.now() - 20 * 60 * 1000);
    await utimes(oldPath, oldTime, oldTime);

    const put = await fetch(`${base}/api/plain-stories/s-gc`, {
      method: 'PUT',
      headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ story: s }),
    });
    expect(put.status).toBe(200);
    expect((await fetch(`${base}/api/plain-stories/s-gc/media/${oldId}`)).status).toBe(404);
    expect((await fetch(`${base}/api/plain-stories/s-gc/media/${freshId}`)).status).toBe(200);
  });

  it('logs a failed write and says what to do about it', async () => {
    const key = 'sk-nano-never-logged-123456';
    const full = Object.assign(new Error(`ENOSPC: no space left on device, write ${key}`), { code: 'ENOSPC', syscall: 'write' });
    const { base, dir } = await startApp({ serverApiKey: key, persistServerKey: async () => { throw full; } });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const put = async (path: string, body: object) => {
        const r = await fetch(base + path, { method: 'PUT', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify(body) });
        return { status: r.status, message: (await r.json() as { error: { message: string } }).error.message };
      };
      expect(await put('/api/server-key', { apiKey: key })).toEqual({ status: 507, message: expect.stringContaining('Free some space') });
      // A real failure: something else stands where the folder should be.
      await writeFile(join(dir, 'plain'), '');
      expect(await put('/api/plain-stories/s-lost', { story: { ...createSampleStory(false), id: 's-lost' } })).toEqual({ status: 500, message: expect.stringContaining('is not read-only') });
      const lines = log.mock.calls.map((c) => String(c[0]));
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain('PUT /api/server-key failed: ENOSPC');
      expect(lines[0]).not.toContain(key);
      expect(lines[1]).toContain('PUT /api/plain-stories/s-lost failed: E');
    } finally {
      log.mockRestore();
    }
  });

  it('has a file on the disk before it replaces the old one, except on drives that cannot do that', async () => {
    const { dir } = await startApp();
    const file = join(dir, 'story.json'), handle = await open(join(dir, 'any'), 'w');
    const flush = vi.spyOn(Object.getPrototypeOf(handle) as typeof handle, 'sync');
    await handle.close();
    try {
      await atomicWriteFile(file, 'one');
      expect(flush).toHaveBeenCalledTimes(1);
      flush.mockRejectedValueOnce(Object.assign(new Error('not supported'), { code: 'EINVAL' }));
      await atomicWriteFile(file, 'two');
      expect(await readFile(file, 'utf8')).toBe('two');
      flush.mockRejectedValueOnce(Object.assign(new Error('disk full'), { code: 'ENOSPC' }));
      await expect(atomicWriteFile(file, 'three')).rejects.toThrow('disk full');
      expect(await readFile(file, 'utf8')).toBe('two');
      expect((await readdir(dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    } finally {
      flush.mockRestore();
    }
  });

  it.skipIf(process.platform === 'win32')('creates files and folders that only the current user can read, and leaves existing folders alone', async () => {
    const { base, dir } = await startApp({ noAuth: true });
    await chmod(dir, 0o755);
    const send = async (method: string, path: string, body: object | Buffer) => {
      const r = await fetch(base + path, { method, headers: { origin: base, 'content-type': Buffer.isBuffer(body) ? 'image/png' : 'application/json' }, body: Buffer.isBuffer(body) ? new Uint8Array(body) : JSON.stringify(body) });
      expect(r.status, path).toBe(200);
    };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
    await send('PUT', '/api/plain-stories/s-private', { story: { ...createSampleStory(false), id: 's-private' } });
    await send('PUT', `/api/plain-stories/s-private/media/${'a'.repeat(32)}`, png);
    await send('POST', '/api/telemetry/s-private', { turn: 1 });
    await send('PUT', '/api/lab/s-lab', { base: null, story: { ...createSampleStory(false), id: 's-lab' } });
    await send('POST', '/api/lab/s-lab/log', { source: 'ui', events: [{ type: 'note' }] });
    const made = await readdir(dir, { recursive: true, withFileTypes: true });
    expect(made.filter((e) => e.isFile())).toHaveLength(5);
    for (const e of made) {
      const { mode } = await stat(join(e.parentPath, e.name));
      expect((mode & 0o777).toString(8), e.name).toBe(e.isDirectory() ? '700' : '600');
    }
    expect(((await stat(dir)).mode & 0o777).toString(8)).toBe('755');
  });

  it('accumulates Story Architect reasoning across multiple tool rounds', async () => {
    let call = 0;
    const draft = {
      title: '', premise: '', narratorPrompt: '', scenery: 'harbor' as const, time: 'dusk' as const,
      playStyle: DEFAULT_PLAY_STYLE, mechanicsPack: 'none' as const, cast: [], codex: [], openings: [],
      artPrompts: { cover: '', backgrounds: [], foregrounds: [] },
    };
    const res = await runArchitectTurn('Build a story', [], {
      settings: { ...DEFAULT_SETTINGS, model: 'test-model', reasoning: undefined, provider: undefined },
      endpoint: 'https://nano-gpt.com/api/v1',
      modelOverride: 'test-model',
      permissions: DEFAULT_ARCHITECT_PERMISSIONS,
      getDraft: () => draft,
      setDraft: () => {},
      getMediaSummary: () => ({ hasCover: false, backgrounds: [], foregrounds: [] }),
      addMedia: async () => [],
      importLibraryCharacters: async () => ({ imported: [], missing: [] }),
      listLibraryCharacters: () => [],
      listExistingStories: () => [],
      readExistingStory: async () => ({ ok: false, reason: 'none' }),
      updateAppSettings: async () => ({ ok: false, reason: 'none' }),
      getMcpServers: () => [],
      generate: async () => {
        call++;
        if (call === 1) {
          return {
            ok: true, content: '', reasoning: 'Round 1 thought.', usage: null, providerExtras: {}, model: 'test-model', finishReason: 'tool_calls', requestId: 'r1',
            request: { url: 'x', body: '{}' },
            toolCalls: [{ id: 'c1', type: 'function', function: { name: 'inspect_workspace', arguments: '{"include":["draft_full"]}' } }],
          };
        }
        return {
          ok: true, content: 'All set!', reasoning: 'Round 2 thought.', usage: null, providerExtras: {}, model: 'test-model', finishReason: 'stop', requestId: 'r2',
          request: { url: 'x', body: '{}' },
        };
      },
      webSearch: async () => ({ ok: true, results: [] }),
      webBrowse: async () => ({ ok: true, pages: [] }),
      webFetchImages: async () => ({ ok: true, images: [] }),
      callMcpBatch: async () => ({ ok: true, results: [] }),
      readMcpResource: async () => ({ ok: false, message: 'none' }),
    }, new AbortController().signal);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.reasoning).toBe('Round 1 thought.\n\nRound 2 thought.');
  });

  it('tracks and cleans Master Vault conflict backup on clearLocal', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
    const mv = createMasterVault({ storage });
    map.set('sillynexus.masterVault.v1.conflict', '{"encrypted":true}');
    expect(mv.hasConflictBackup()).toBe(true);
    mv.clearLocal();
    expect(mv.hasConflictBackup()).toBe(false);
  });
});
