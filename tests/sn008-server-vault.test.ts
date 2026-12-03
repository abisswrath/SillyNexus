import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import type { AppOptions } from '../server/app.ts';
import { createVault } from '../src/core/vaultCrypto.ts';
import { serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import { serializeSave } from '../src/core/storage.ts';
import type { Story } from '../src/core/types.ts';
import { createSampleStory } from './fixtures.ts';

const PW = 'correct horse battery staple';
const PASS = 'correct horse battery';
const MARKER = 'PRIVATE-MARKER-9f3a1c';
const SERVER_KEY = 'sk-server-secret-777';
let dir = '';
let base: ReturnType<typeof JSON.parse>;

beforeAll(async () => {
  const { envelope } = await createVault({ id: 'x', title: 'T', createdAt: 1, updatedAt: 1 }, MARKER, [], PW);
  base = JSON.parse(serializeEnvelope(envelope));
}, 60_000);
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sn008srv-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Same ciphertext, different public metadata: the server never decrypts, so this is a valid opaque record. */
function sealed(id: string, updatedAt: number, title = id, mutate?: (e: Record<string, unknown>) => void): string {
  const e = structuredClone(base) as Record<string, unknown>;
  e.story = { id, title, createdAt: 1, updatedAt };
  mutate?.(e);
  return JSON.stringify(e);
}
function legacy(id: string, updatedAt: number, title = id): string {
  const s = { ...createSampleStory(false), id, title, updatedAt, notes: MARKER } as Story;
  return serializeSave([s]);
}
const sha = (t: string) => createHash('sha256').update(t).digest('hex');

async function run(opts: AppOptions, fn: (port: number) => Promise<void>) {
  const app: Server = createApp({ distDir: 'dist', dataDir: dir, ...opts });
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
  const f = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(origin + path, { ...init, headers: { origin, ...(cookie ? { cookie } : {}), ...(init.headers as Record<string, string> | undefined) } });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0] ?? '';
    return res;
  };
  const json = { 'content-type': 'application/json' };
  return {
    f,
    login: (passphrase: string) => f('/api/login', { method: 'POST', headers: json, body: JSON.stringify({ passphrase }) }),
    put: (id: string, text: string, q = '') => f(`/api/library/${id}${q}`, { method: 'PUT', headers: json, body: text }),
    cPut: (name: string, text: string, rev?: string) =>
      f(`/api/library/conflicts/${name}`, { method: 'PUT', headers: { ...json, ...(rev === undefined ? {} : { 'if-match': `"${rev}"` }) }, body: text }),
    cDel: (name: string, rev?: string) => f(`/api/library/conflicts/${name}`, { method: 'DELETE', headers: rev === undefined ? {} : { 'if-match': `"${rev}"` } }),
  };
}

async function allText(): Promise<string> {
  let out = '';
  for (const f of await readdir(dir)) out += await readFile(join(dir, f), 'utf8');
  return out;
}

describe('encrypted library writes', () => {
  it('round-trips an opaque envelope byte for byte and lists encrypted:true', async () => {
    await run({}, async (port) => {
      const c = client(port);
      const text = sealed('s_one', 1000, 'Public title');
      expect((await c.put('s_one', text)).status).toBe(200);
      expect(await (await c.f('/api/library/s_one')).text()).toBe(text);
      const list = (await (await c.f('/api/library')).json()) as { stories: unknown[]; readableConflicts: string[] };
      expect(list.stories).toEqual([{ id: 's_one', title: 'Public title', updatedAt: 1000, encrypted: true }]);
      expect(list.readableConflicts).toEqual([]);
      expect(await readFile(join(dir, 's_one.json'), 'utf8')).toBe(text);
      expect(await allText()).not.toContain(MARKER);
    });
  }, 30_000);

  it('refuses plaintext for new ids, legacy ids and ids deleted earlier', async () => {
    await run({}, async (port) => {
      const c = client(port);
      expect((await c.put('s_new', legacy('s_new', 5))).status).toBe(400);
      await writeFile(join(dir, 's_old.json'), legacy('s_old', 10));
      expect((await c.put('s_old', legacy('s_old', 20), '?base=10')).status).toBe(400);
      expect((await c.put('s_old', legacy('s_old', 20), '?base=10&migrate=1')).status).toBe(400);
      expect((await c.put('s_gone', sealed('s_gone', 1))).status).toBe(200);
      expect((await c.f('/api/library/s_gone?base=1', { method: 'DELETE' })).status).toBe(200);
      expect((await c.put('s_gone', legacy('s_gone', 2))).status).toBe(400);
      expect((await c.put('s_gone', '{"stories":[]}')).status).toBe(400);
      expect((await readdir(dir)).sort()).toEqual(['s_gone.deleted.json', 's_old.json']);
    });
  }, 30_000);

  it('writes a content-free tombstone on deleting a sealed story, lists it, and clears it on a later save', async () => {
    await run({}, async (port) => {
      const c = client(port);
      await writeFile(join(dir, 's_leg.json'), legacy('s_leg', 10));
      expect((await c.put('s_t', sealed('s_t', 10))).status).toBe(200);
      expect((await c.f('/api/library/s_t?base=10', { method: 'DELETE' })).status).toBe(200);
      expect((await c.f('/api/library/s_leg?base=10', { method: 'DELETE' })).status).toBe(200);
      const tomb = JSON.parse(await readFile(join(dir, 's_t.deleted.json'), 'utf8')) as Record<string, unknown>;
      expect(Object.keys(tomb).sort()).toEqual(['deletedAt', 'id']);
      expect(tomb.id).toBe('s_t');
      const list = (await (await c.f('/api/library')).json()) as { stories: unknown[]; deleted: { id: string; at: number }[] };
      expect(list.stories).toEqual([]);
      expect(list.deleted).toEqual([{ id: 's_t', at: tomb.deletedAt }]); // legacy deletions leave no tombstone
      expect((await c.put('s_t', sealed('s_t', 20), '?base=10')).status).toBe(200);
      const after = (await (await c.f('/api/library')).json()) as { deleted: unknown[] };
      expect(after.deleted).toEqual([]);
      expect((await readdir(dir)).sort()).toEqual(['s_t.json']);
    });
  }, 30_000);

  it('rejects unknown public fields, oversize bodies, id mismatch and configured secrets in public metadata', async () => {
    await run({ serverApiKey: SERVER_KEY, maxStoryBytes: 64 * 1024 }, async (port) => {
      const c = client(port);
      expect((await c.put('s_a', sealed('s_a', 1, 's_a', (e) => (e.extra = 'x')))).status).toBe(400);
      expect((await c.put('s_a', sealed('s_b', 1))).status).toBe(400);
      expect((await c.put('s_a', sealed('s_a', 1, `key ${SERVER_KEY}`))).status).toBe(400);
      const big = sealed('s_a', 1, 's_a', (e) => ((e.parts as { story: { ct: string } }).story.ct = 'A'.repeat(100_000)));
      expect((await c.put('s_a', big)).status).toBe(413);
      expect((await c.put('..%5Cx', sealed('x', 1))).status).toBe(400);
      expect(await readdir(dir)).toEqual([]);
    });
  }, 30_000);

  it('keeps both ciphertext copies on a sealed concurrent edit', async () => {
    await run({}, async (port) => {
      const c = client(port);
      expect((await c.put('s_c', sealed('s_c', 100))).status).toBe(200);
      expect((await c.put('s_c', sealed('s_c', 200, 'A'), '?base=100')).status).toBe(200);
      const b = await c.put('s_c', sealed('s_c', 150, 'B'), '?base=100');
      expect(b.status).toBe(200);
      expect(((await b.json()) as { conflict?: { kept: string } }).conflict?.kept).toBe('server');
      const files = await readdir(dir);
      expect(files.filter((f) => f.includes('.conflict-'))).toHaveLength(1);
      expect(await allText()).not.toContain(MARKER);
      for (const f of files) expect(JSON.parse(await readFile(join(dir, f), 'utf8')).format).toBe('sillynexus.vault');
    });
  }, 30_000);
});

describe('explicit legacy migration', () => {
  it('requires ?migrate=1 and the exact base revision, then replaces the legacy record without a plaintext copy', async () => {
    await run({}, async (port) => {
      const c = client(port);
      await writeFile(join(dir, 's_m.json'), legacy('s_m', 10));
      const list = (await (await c.f('/api/library')).json()) as { stories: { encrypted: boolean }[] };
      expect(list.stories[0]?.encrypted).toBe(false);
      expect(await (await c.f('/api/library/s_m')).text()).toContain(MARKER);

      const s = sealed('s_m', 11);
      expect((await c.put('s_m', s, '?base=10')).status).toBe(409);
      expect((await c.put('s_m', s, '?base=9&migrate=1')).status).toBe(409);
      expect((await c.put('s_m', s, '?migrate=1')).status).toBe(409);
      expect(await readdir(dir)).toEqual(['s_m.json']);
      expect(await allText()).toContain(MARKER);

      expect((await c.put('s_m', s, '?base=10&migrate=1')).status).toBe(200);
      expect(await readdir(dir)).toEqual(['s_m.json']);
      expect(await readFile(join(dir, 's_m.json'), 'utf8')).toBe(s);
      expect(await allText()).not.toContain(MARKER);
      // Retry of the identical migration is idempotent and creates no copies.
      expect((await c.put('s_m', s, '?base=10&migrate=1')).status).toBe(200);
      expect(await readdir(dir)).toEqual(['s_m.json']);
    });
  }, 30_000);
});

describe('conflict file operations', () => {
  const name = 's_k.conflict-1.json';

  it('requires authentication', async () => {
    await run({ passphrase: PASS }, async (port) => {
      const c = client(port);
      await writeFile(join(dir, name), legacy('s_k', 1));
      expect((await c.f(`/api/library/conflicts/${name}`)).status).toBe(401);
      expect((await c.cDel(name, sha(legacy('s_k', 1)))).status).toBe(401);
      expect(await readdir(dir)).toEqual([name]);
    });
  });

  it('reads with an ETag, encrypts only with a matching If-Match, and deletes with a matching If-Match', async () => {
    await run({}, async (port) => {
      const c = client(port);
      const text = legacy('s_k', 1);
      await writeFile(join(dir, name), text);
      const list = (await (await c.f('/api/library')).json()) as { conflicts: string[]; readableConflicts: string[] };
      expect(list.conflicts).toEqual([name]);
      expect(list.readableConflicts).toEqual([name]);

      const got = await c.f(`/api/library/conflicts/${name}`);
      expect(got.status).toBe(200);
      expect(await got.text()).toBe(text);
      expect(got.headers.get('etag')).toBe(`"${sha(text)}"`);

      const env = sealed('s_k', 1);
      expect((await c.cPut(name, env)).status).toBe(428);
      expect((await c.cPut(name, env, 'f'.repeat(64))).status).toBe(412);
      expect((await c.cPut(name, legacy('s_k', 1), sha(text))).status).toBe(400);
      expect((await c.cPut(name, sealed('s_other', 1), sha(text))).status).toBe(400);
      expect(await readFile(join(dir, name), 'utf8')).toBe(text);

      expect((await c.cPut(name, env, sha(text))).status).toBe(200);
      expect(await readFile(join(dir, name), 'utf8')).toBe(env);
      expect(await readdir(dir)).toEqual([name]);
      expect(await allText()).not.toContain(MARKER);
      expect((await (await c.f('/api/library')).json() as { readableConflicts: string[] }).readableConflicts).toEqual([]);

      await writeFile(join(dir, 's_k.conflict-2.json'), text);
      expect((await c.cDel('s_k.conflict-2.json')).status).toBe(428);
      expect((await c.cDel('s_k.conflict-2.json', 'f'.repeat(64))).status).toBe(412);
      expect((await c.cDel('s_k.conflict-2.json', sha(text))).status).toBe(200);
      expect(await readdir(dir)).toEqual([name]);

      expect((await c.cDel(name)).status).toBe(428);
      expect((await c.cDel(name, 'f'.repeat(64))).status).toBe(412);
      expect(await readdir(dir)).toEqual([name]);
      expect((await c.cDel(name, sha(env))).status).toBe(200);
      expect(await readdir(dir)).toEqual([]);
    });
  }, 30_000);

  it('rejects bad names and leaves unmanaged or unparseable files untouched', async () => {
    await run({}, async (port) => {
      const c = client(port);
      await writeFile(join(dir, 's_u.conflict-1.json'), 'not json');
      await writeFile(join(dir, 'notes.txt'), 'hello');
      for (const bad of ['..%2Fx.conflict-1.json', 's_u.json', 'notes.txt', '..%5Cx.conflict-1.json']) {
        expect((await c.f(`/api/library/conflicts/${bad}`)).status).toBeGreaterThanOrEqual(400);
        expect((await c.cDel(bad, sha('hello'))).status).toBeGreaterThanOrEqual(400);
      }
      expect((await c.f('/api/library/conflicts/s_u.conflict-1.json')).status).toBe(404);
      expect((await c.cDel('s_u.conflict-1.json', sha('not json'))).status).toBe(404);
      expect((await c.cPut('s_u.conflict-1.json', sealed('s_u', 1), sha('not json'))).status).toBe(404);
      expect(await readFile(join(dir, 's_u.conflict-1.json'), 'utf8')).toBe('not json');
      expect(await readFile(join(dir, 'notes.txt'), 'utf8')).toBe('hello');
      const list = (await (await c.f('/api/library')).json()) as { readableConflicts: string[] };
      expect(list.readableConflicts).toEqual([]);
    });
  }, 30_000);
});

describe('policy headers', () => {
  it('allows WASM only via wasm-unsafe-eval, never unsafe-eval', async () => {
    await writeFile(join(dir, 'index.html'), '<!doctype html><title>t</title>');
    await run({ distDir: dir }, async (port) => {
      const res = await client(port).f('/index.html');
      expect(res.status).toBe(200);
      const csp = res.headers.get('content-security-policy') ?? '';
      expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
      expect(csp.replace("'wasm-unsafe-eval'", '')).not.toContain('unsafe-eval');
    });
  });
});
