import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createVault } from '../src/core/vaultCrypto.ts';
import { serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import { once } from 'node:events';
import { request } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';
import { RateLimiter, resolveConfig, SessionStore } from '../server/auth.ts';
import { LibraryStore } from '../server/library.ts';
import { createSampleStory } from './fixtures.ts';
import { serializeSave } from '../src/core/storage.ts';
import type { Story } from '../src/core/types.ts';
import { mergeIntoLibrary, planSync, recordDeletion, runSync } from '../src/core/sync.ts';
import type { SyncDeps, SyncState } from '../src/core/sync.ts';

const PASS = 'correct horse battery';
const SERVER_KEY = 'sk-server-secret-777';
let dir = '';

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sn003-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function run(opts: AppOptions, fn: (port: number) => Promise<void>) {
  const app: Server = createApp({ distDir: 'dist', ...opts });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  try {
    await fn((app.address() as AddressInfo).port);
  } finally {
    app.closeAllConnections();
    app.close();
  }
}

/** Raw request so the Host header can be chosen freely. */
function raw(port: number, path: string, headers: Record<string, string>, method = 'GET', body?: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (text += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    r.on('error', reject);
    r.end(body);
  });
}

function client(port: number) {
  const origin = `http://127.0.0.1:${port}`;
  let cookie = '';
  const f = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(origin + path, { ...init, headers: { origin, ...(cookie ? { cookie } : {}), ...(init.headers as Record<string, string> | undefined) } });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0] ?? '';
    return res;
  };
  return {
    f,
    login: (passphrase: string) => f('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase }) }),
    put: (id: string, text: string, base?: number) =>
      f(`/api/library/${id}${base === undefined ? '' : `?base=${base}`}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: text }),
  };
}

function story(id: string, updatedAt: number, title = id): Story {
  return { ...createSampleStory(false), id, title, updatedAt };
}
const save = (s: Story) => serializeSave([s]);

let vaultBase: Record<string, unknown>;
beforeAll(async () => {
  const { envelope } = await createVault({ id: 'x', title: 'T', createdAt: 1, updatedAt: 1 }, 'synthetic', [], 'correct horse battery staple');
  vaultBase = JSON.parse(serializeEnvelope(envelope));
}, 60_000);

/** Opaque sealed record: the server never decrypts, so shared ciphertext with distinct public metadata is valid. */
function sealed(id: string, updatedAt: number, title = id): string {
  return JSON.stringify({ ...vaultBase, story: { id, title, createdAt: 1, updatedAt } });
}

describe('remote access configuration', () => {
  it('defaults to loopback and local-only', () => {
    const c = resolveConfig(() => undefined);
    expect(c.host).toBe('127.0.0.1');
    expect(c.remote).toBe(false);
    expect(c.allowedHosts).toEqual([]);
  });

  it('refuses remote mode without a passphrase, or with a short one', () => {
    expect(() => resolveConfig((n) => ({ SILLYNEXUS_HOST: '0.0.0.0' })[n])).toThrow(/PASSPHRASE/);
    expect(() => resolveConfig((n) => ({ SILLYNEXUS_ALLOWED_HOSTS: 'pc.tailnet.ts.net' })[n])).toThrow(/PASSPHRASE/);
    expect(() => resolveConfig((n) => ({ SILLYNEXUS_HOST: '0.0.0.0', SILLYNEXUS_PASSPHRASE: 'short' })[n])).toThrow(/at least/);
    expect(() => resolveConfig((n) => ({ SILLYNEXUS_ALLOWED_HOSTS: 'evil.*' , SILLYNEXUS_PASSPHRASE: PASS })[n])).toThrow();
    const c = resolveConfig((n) => ({ SILLYNEXUS_ALLOWED_HOSTS: 'PC.tailnet.ts.net', SILLYNEXUS_PASSPHRASE: PASS })[n]);
    expect(c.remote).toBe(true);
    expect(c.allowedHosts).toEqual(['pc.tailnet.ts.net']);
  });

  it('the default server rejects a foreign Host', async () => {
    await run({}, async (port) => {
      expect((await raw(port, '/api/health', { host: 'evil.example' })).status).toBe(403);
      expect((await raw(port, '/api/health', { host: `127.0.0.1:${port}` })).status).toBe(200);
    });
  });

  it('accepts a configured extra Host/Origin and nothing else', async () => {
    await run({ allowedHosts: ['pc.tailnet.ts.net'], passphrase: PASS }, async (port) => {
      expect((await raw(port, '/api/health', { host: 'pc.tailnet.ts.net' })).status).toBe(200);
      expect((await raw(port, '/api/health', { host: 'other.ts.net' })).status).toBe(403);
      const body = JSON.stringify({ passphrase: PASS });
      const h = { host: 'pc.tailnet.ts.net', 'content-type': 'application/json' };
      expect((await raw(port, '/api/login', { ...h, origin: 'https://pc.tailnet.ts.net' }, 'POST', body)).status).toBe(200);
      expect((await raw(port, '/api/login', { ...h, origin: 'https://evil.example' }, 'POST', body)).status).toBe(403);
    });
  });
});

describe('passphrase login', () => {
  it('without a passphrase nothing changes: health says auth none, APIs are open', async () => {
    await run({ dataDir: dir }, async (port) => {
      const c = client(port);
      const h = (await (await c.f('/api/health')).json()) as Record<string, unknown>;
      expect(h.auth).toBe('none');
      expect((await c.f('/api/library')).status).toBe(200);
    });
  });

  it('blocks APIs until login, sets a strict HttpOnly cookie, and logout ends the session', async () => {
    await run({ passphrase: PASS, dataDir: dir }, async (port) => {
      const c = client(port);
      expect((await c.f('/api/library')).status).toBe(401);
      expect((await c.f('/api/generate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
      const h = (await (await c.f('/api/health')).json()) as Record<string, unknown>;
      expect(h).toMatchObject({ auth: 'required', session: false });
      expect(JSON.stringify(h)).not.toContain(PASS);

      expect((await c.login('wrong passphrase!!')).status).toBe(401);
      const ok = await c.login(PASS);
      expect(ok.status).toBe(200);
      const cookie = ok.headers.get('set-cookie') ?? '';
      expect(cookie).toMatch(/HttpOnly/);
      expect(cookie).toMatch(/SameSite=Strict/);
      expect(cookie).not.toMatch(/Secure/);
      expect(cookie).not.toContain(PASS);
      expect((await c.f('/api/library')).status).toBe(200);
      expect(((await (await c.f('/api/health')).json()) as Record<string, unknown>).session).toBe(true);

      expect((await c.f('/api/logout', { method: 'POST' })).status).toBe(200);
      expect((await c.f('/api/library')).status).toBe(401);
    });
  });

  it('a stolen cookie stops working after logout', async () => {
    await run({ passphrase: PASS, dataDir: dir }, async (port) => {
      const c = client(port);
      const set = (await c.login(PASS)).headers.get('set-cookie') ?? '';
      const stolen = set.split(';')[0] ?? '';
      await c.f('/api/logout', { method: 'POST' });
      const r = await fetch(`http://127.0.0.1:${port}/api/library`, { headers: { cookie: stolen } });
      expect(r.status).toBe(401);
    });
  });

  it('keeps devices signed in after a restart, until they sign out or the passphrase changes', async () => {
    const file = join(dir, '.sessions.json');
    const signIn = async (port: number) => ((await client(port).login(PASS)).headers.get('set-cookie') ?? '').split(';')[0] ?? '';
    /** What the library answers to this cookie after a restart. */
    const afterRestart = async (cookie: string, passphrase = PASS) => {
      let status = 0;
      await run({ passphrase, dataDir: dir }, async (port) => { status = (await raw(port, '/api/library', { host: `127.0.0.1:${port}`, cookie })).status; });
      return status;
    };
    let phone = '', left = '';
    await run({ passphrase: PASS, dataDir: dir }, async (port) => {
      phone = await signIn(port);
      left = await signIn(port);
      expect((await raw(port, '/api/logout', { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, cookie: left }, 'POST')).status).toBe(200);
    });
    expect([await afterRestart(phone), await afterRestart(left)]).toEqual([200, 401]);
    // Whoever reads the file cannot sign in with it.
    const saved = await readFile(file, 'utf8');
    for (const secret of [PASS, phone.split('=')[1]!]) expect(saved).not.toContain(secret);
    for (const hash of Object.keys(JSON.parse(saved) as object)) expect(await afterRestart(`sn_session=${hash}`)).toBe(401);
    // Changed by hand in .env.local.
    expect(await afterRestart(phone, 'another long passphrase')).toBe(401);

    // Changed in the app: this server goes on until it is started again.
    const remote = { apply: async () => ({ ok: true, restarting: false, tailscaleUrl: null }) } as unknown as AppOptions['remote'];
    await run({ passphrase: PASS, dataDir: dir, remote }, async (port) => {
      const c = client(port);
      await c.login(PASS);
      expect((await c.f('/api/remote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase: 'another long passphrase' }) })).status).toBe(200);
      expect((await c.f('/api/library')).status).toBe(200);
      expect(existsSync(file)).toBe(false);
    });
  });

  it('ends a session 30 days after it was last used, restarts included', async () => {
    const day = 86_400_000, saved = { file: join(dir, '.sessions.json'), passphrase: PASS };
    const token = await new SessionStore(saved, 0).create(0);
    /** Uses the session on that day, and waits until the later date is on the disk: another sign-in is written after it. */
    const useOn = async (n: number) => {
      const store = new SessionStore(saved, n * day), valid = store.verify(token, n * day);
      await store.create(n * day);
      return valid;
    };
    expect(await useOn(20)).toBe(true);
    expect(await useOn(49)).toBe(true);
    expect(await useOn(80)).toBe(false);
  });

  it('rate-limits repeated failures', async () => {
    await run({ passphrase: PASS, loginLimiter: new RateLimiter(3, 60_000) }, async (port) => {
      const c = client(port);
      for (let i = 0; i < 3; i++) expect((await c.login('nope nope nope')).status).toBe(401);
      expect((await c.login('nope nope nope')).status).toBe(429);
      expect((await c.login(PASS)).status).toBe(429);
    });
  });
});

describe('server library', () => {
  it('round-trips put, list, get and delete without leaving temp files or keys', async () => {
    await run({ dataDir: dir, serverApiKey: SERVER_KEY }, async (port) => {
      const c = client(port);
      const text = sealed('s_one', 1000, 'First');
      const put = await c.put('s_one', text);
      expect(put.status).toBe(200);
      const list = (await (await c.f('/api/library')).json()) as { stories: { id: string; title: string; updatedAt: number; encrypted: boolean }[] };
      expect(list.stories).toEqual([{ id: 's_one', title: 'First', updatedAt: 1000, encrypted: true }]);
      expect(await (await c.f('/api/library/s_one')).text()).toBe(text);
      expect((await c.put('s_plain', save(story('s_plain', 1)))).status).toBe(400);

      const files = await readdir(dir);
      expect(files).toEqual(['s_one.json']);
      for (const f of files) expect(await readFile(join(dir, f), 'utf8')).not.toContain(SERVER_KEY);

      expect((await c.put('s_two', sealed('s_two', 5, `key ${SERVER_KEY}`))).status).toBe(400);
      expect(await readdir(dir)).toEqual(['s_one.json']);

      expect((await c.f('/api/library/s_one?base=999', { method: 'DELETE' })).status).toBe(409);
      expect((await c.f('/api/library/s_one?base=1000', { method: 'DELETE' })).status).toBe(200);
      expect((await c.f('/api/library/s_one')).status).toBe(404);
      expect(await readdir(dir)).toEqual(['s_one.deleted.json']);
    });
  });

  it('rejects path traversal, mismatched ids, wrong content-type, oversize and cross-origin writes', async () => {
    await run({ dataDir: dir, maxStoryBytes: 64 * 1024 }, async (port) => {
      const c = client(port);
      expect((await c.f('/api/library/..%2F..%2Fetc')).status).toBe(400);
      expect((await c.put('..%5Cx', sealed('x', 1))).status).toBe(400);
      expect((await c.put('s_a', sealed('s_b', 1))).status).toBe(400);
      expect((await c.f('/api/library/s_a', { method: 'PUT', headers: { 'content-type': 'text/plain' }, body: sealed('s_a', 1) })).status).toBe(415);
      expect((await c.put('s_big', sealed('s_big', 1) + ' '.repeat(100_000))).status).toBe(413);
      const cross = await fetch(`http://127.0.0.1:${port}/api/library/s_a`, { method: 'PUT', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: sealed('s_a', 1) });
      expect(cross.status).toBe(403);
      expect(await readdir(dir).catch(() => [])).toEqual([]);
    });
  });

  it('keeps both versions on a concurrent edit', async () => {
    const store = new LibraryStore(dir);
    expect((await store.put('s_c', sealed('s_c', 100, 'v100'), undefined)).ok).toBe(true);
    // Device A saw 100 and pushes 200; device B also saw 100 and pushes 150.
    expect(await store.put('s_c', sealed('s_c', 200, 'A'), 100)).toEqual({ ok: true, updatedAt: 200 });
    const b = await store.put('s_c', sealed('s_c', 150, 'B'), 100);
    expect(b).toMatchObject({ ok: true, updatedAt: 200, conflict: { kept: 'server' } });
    const later = await store.put('s_c', sealed('s_c', 300, 'C'), 100);
    expect(later).toMatchObject({ ok: true, updatedAt: 300, conflict: { kept: 'incoming' } });
    const files = (await readdir(dir)).sort();
    expect(files.filter((f) => f.includes('.conflict-'))).toHaveLength(2);
    expect(files.some((f) => f.endsWith('.tmp'))).toBe(false);
    const list = await store.list();
    expect(list.stories).toEqual([{ id: 's_c', title: 'C', updatedAt: 300, encrypted: true }]);
    expect(list.conflicts).toHaveLength(2);
    const fresh = new LibraryStore(dir);
    expect((await fresh.list()).stories[0]?.updatedAt).toBe(300);
  });
});

describe('client sync planning', () => {
  const empty: SyncState = { seen: {}, deleted: {} };

  it('pushes new local stories and pulls new server stories', () => {
    const a = planSync([{ id: 'l', updatedAt: 5 }], [{ id: 'r', title: 'R', updatedAt: 7, encrypted: false }], empty);
    expect(a).toEqual([{ kind: 'push', id: 'l', base: undefined }, { kind: 'pull', id: 'r' }]);
  });

  it('drops an untouched auto-created demo on a fresh device when the server has stories', () => {
    const local = [{ id: 'demo', updatedAt: 1 }];
    expect(planSync(local, [{ id: 'r', title: 'R', updatedAt: 7, encrypted: false }], empty, { demo: 1 })).toContainEqual({ kind: 'drop', id: 'demo' });
    expect(planSync(local, [], empty, { demo: 1 })).toEqual([{ kind: 'push', id: 'demo', base: undefined }]);
    expect(planSync([{ id: 'demo', updatedAt: 2 }], [{ id: 'r', title: 'R', updatedAt: 7, encrypted: false }], empty, { demo: 1 })).toContainEqual({ kind: 'push', id: 'demo', base: undefined });
  });

  it('handles edits, remote deletes, local deletes and resurrection by a newer edit', () => {
    const seen: SyncState = { seen: { a: 10, b: 10, c: 10 }, deleted: {} };
    const a = planSync(
      [{ id: 'a', updatedAt: 20 }, { id: 'b', updatedAt: 10 }, { id: 'c', updatedAt: 10 }],
      [{ id: 'a', title: '', updatedAt: 10, encrypted: false }, { id: 'b', title: '', updatedAt: 30, encrypted: false }],
      seen,
    );
    expect(a).toEqual([{ kind: 'push', id: 'a', base: 10 }, { kind: 'pull', id: 'b' }, { kind: 'drop', id: 'c' }]);
    const del = recordDeletion(seen, 'a');
    expect(del).toEqual({ seen: { b: 10, c: 10 }, deleted: { a: 10 } });
    expect(planSync([], [{ id: 'a', title: '', updatedAt: 10, encrypted: false }], del)).toEqual([{ kind: 'delete', id: 'a', base: 10 }]);
    expect(planSync([], [{ id: 'a', title: '', updatedAt: 11, encrypted: false }], del)).toEqual([{ kind: 'pull', id: 'a' }]);
    expect(planSync([], [], del)).toEqual([{ kind: 'forget', id: 'a' }]);
  });

  it('merges pulled stories without clobbering newer local edits', () => {
    const lib = { stories: [story('a', 50), story('b', 5)], activeId: 'b' };
    const next = mergeIntoLibrary(lib, [story('a', 40), story('b', 6), story('n', 1)], [{ id: 'b', updatedAt: 6 }]);
    expect(next.stories.map((s) => [s.id, s.updatedAt])).toEqual([['a', 50], ['n', 1]]);
    expect(next.activeId).toBe('a');
    expect(mergeIntoLibrary(lib, [], [])).toBe(lib);
  });
});

describe('runSync between two devices through one server store', () => {
  // The store only accepts sealed records, so this adapter stands in for client-side encryption:
  // it keeps each plaintext save beside an opaque envelope with the same public metadata.
  function depsFor(store: LibraryStore): SyncDeps {
    const plain = new Map<string, string>();
    return {
      listLibrary: async () => ({ ok: true, ...(await store.list()) }),
      getStory: async (id) => {
        const t = await store.get(id);
        const p = t === null ? undefined : plain.get(t);
        return p === undefined ? { ok: false, status: 404, message: 'missing' } : { ok: true, text: p };
      },
      putStory: async (id, text, base) => {
        const s = JSON.parse(text).stories[0] as Story;
        const env = sealed(id, s.updatedAt, s.title);
        plain.set(env, text);
        const r = await store.put(id, env, base);
        return r.ok ? r : { ok: false, status: r.status, message: r.message };
      },
      deleteStory: async (id, base) => {
        const r = await store.delete(id, base);
        return r.ok ? r : { ok: false, status: r.status, message: r.message };
      },
      exportMedia: async () => [],
      importMedia: async () => 0,
    };
  }

  it('device B receives what device A wrote, and deletions propagate', async () => {
    const deps = depsFor(new LibraryStore(dir));
    const a1 = await runSync([story('s_x', 100, 'Shared')], { seen: {}, deleted: {} }, deps);
    expect(a1).toMatchObject({ ok: true, pushed: 1 });

    const demo = story('demo_b', 1);
    const b1 = await runSync([demo], { seen: {}, deleted: {} }, deps, { demo_b: 1 });
    expect(b1.ok).toBe(true);
    expect(b1.pulled.map((s) => s.title)).toEqual(['Shared']);
    expect(b1.drops).toEqual([{ id: 'demo_b', updatedAt: 1 }]);
    expect(b1.pushed).toBe(0);
    const bLib = mergeIntoLibrary({ stories: [demo], activeId: 'demo_b' }, b1.pulled, b1.drops);
    expect(bLib.stories.map((s) => s.id)).toEqual(['s_x']);

    const aState = recordDeletion(a1.state, 's_x');
    const a2 = await runSync([], aState, deps);
    expect(a2.ok).toBe(true);
    expect(a2.state.deleted).toEqual({});
    const b2 = await runSync(bLib.stories, b1.state, deps);
    expect(b2.drops).toEqual([{ id: 's_x', updatedAt: 100 }]);
  });

  it('reports a conflict notice and pulls the winning version', async () => {
    const store = new LibraryStore(dir);
    const deps = depsFor(store);
    const a = await runSync([story('s_y', 100)], { seen: {}, deleted: {} }, deps);
    await runSync([story('s_y', 300, 'Phone edit')], a.state, deps);
    const b = await runSync([story('s_y', 200, 'Laptop edit')], a.state, deps);
    expect(b.ok).toBe(true);
    expect(b.notices.join(' ')).toMatch(/edited on another device more recently/);
    expect(b.pulled.map((s) => s.title)).toEqual(['Phone edit']);
    expect((await store.list()).conflicts).toHaveLength(1);
  });

  it('reports 401 as unauthorized and network failure as an error, never throwing', async () => {
    const off: SyncDeps = { ...depsFor(new LibraryStore(dir)), listLibrary: async () => ({ ok: false, status: 401, message: 'Sign in first.' }) };
    expect(await runSync([story('q', 1)], { seen: {}, deleted: {} }, off)).toMatchObject({ ok: false, unauthorized: true });
    const down: SyncDeps = { ...off, listLibrary: async () => ({ ok: false, status: 0, message: 'unreachable' }) };
    const r = await runSync([story('q', 1)], { seen: {}, deleted: {} }, down);
    expect(r).toMatchObject({ ok: false, error: 'unreachable' });
    expect(r.unauthorized).toBeUndefined();
  });
});
