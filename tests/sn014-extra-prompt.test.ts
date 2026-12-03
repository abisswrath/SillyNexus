import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { createVault } from '../src/core/vaultCrypto.ts';
import { serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import { applyExtraPrompt, decideSync } from '../src/core/extraPrompt.ts';
import type { LocalExtra, ServerExtra } from '../src/core/extraPrompt.ts';

const PW = 'correct horse battery staple';
const MARKER = 'EXTRA-MARKER-4c2e77';
let dir = '';
let base: Record<string, unknown>;

beforeAll(async () => {
  const { envelope } = await createVault({ id: 'extra-prompt', title: 'Extra', createdAt: 1, updatedAt: 1 }, JSON.stringify({ text: MARKER }), [], PW);
  base = JSON.parse(serializeEnvelope(envelope));
}, 60_000);
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'sn014-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function sealed(updatedAt: number, id = 'extra-prompt'): string {
  const e = structuredClone(base);
  e.story = { id, title: 'Extra', createdAt: 1, updatedAt };
  return JSON.stringify(e);
}

async function run(fn: (c: ReturnType<typeof client>) => Promise<void>) {
  const app: Server = createApp({ distDir: 'dist', dataDir: dir });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  try { await fn(client((app.address() as AddressInfo).port)); } finally { app.closeAllConnections(); app.close(); }
}
function client(port: number) {
  const origin = `http://127.0.0.1:${port}`;
  let cookie = '';
  const f = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(origin + path, { ...init, headers: { origin, ...(cookie ? { cookie } : {}), 'content-type': 'application/json', ...(init.headers as Record<string, string> | undefined) } });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0] ?? '';
    return res;
  };
  const body = (o: unknown) => JSON.stringify(o);
  return {
    f,
    put: (envelope: string, b: number | null) => f('/api/extra-prompt', { method: 'PUT', body: body({ envelope, base: b }) }),
    del: (b: number | null) => f('/api/extra-prompt', { method: 'DELETE', body: body({ base: b }) }),
    get: () => f('/api/extra-prompt'),
  };
}
async function allText(): Promise<string> {
  let out = '';
  for (const f of await readdir(dir, { recursive: true })) {
    try { out += await readFile(join(dir, f), 'utf8'); } catch { /* directory */ }
  }
  return out;
}

describe('extra prompt server route', () => {
  it('answers empty when unset, round-trips an opaque envelope and never lists it as a story', async () => {
    await run(async (c) => {
      const empty = await c.get();
      expect(empty.status).toBe(200);
      expect(await empty.json()).toEqual({ ok: true, envelope: null, updatedAt: null });
      const text = sealed(1000);
      expect((await c.put(text, null)).status).toBe(200);
      const got = (await (await c.get()).json()) as { envelope: string; updatedAt: number };
      expect(got.envelope).toBe(text);
      expect(got.updatedAt).toBe(1000);
      const list = (await (await c.f('/api/library')).json()) as { stories: unknown[] };
      expect(list.stories).toEqual([]);
      expect((await c.f('/api/library/extra-prompt')).status).toBe(404);
      expect(await allText()).not.toContain(MARKER);
    });
  }, 30_000);

  it('is compare-and-set and keeps a tombstone after deletion', async () => {
    await run(async (c) => {
      expect((await c.put(sealed(1000), null)).status).toBe(200);
      expect((await c.put(sealed(2000), null)).status).toBe(412);
      expect((await c.put(sealed(2000), 1000)).status).toBe(200);
      expect((await c.del(1000)).status).toBe(412);
      expect((await c.del(2000)).status).toBe(200);
      const r = await c.get();
      expect(r.status).toBe(200);
      const gone = (await r.json()) as { envelope: unknown; deletedAt?: number };
      expect(gone.envelope).toBeNull();
      expect(gone.deletedAt).toBeTypeOf('number');
      expect((await c.put(sealed(3000), 2000)).status).toBe(412);
    });
  }, 30_000);

  it('rejects wrong ids, bad envelopes, plaintext and oversize bodies', async () => {
    await run(async (c) => {
      expect((await c.put(sealed(1, 's_other'), null)).status).toBe(400);
      expect((await c.put('not json', null)).status).toBe(400);
      expect((await c.put(JSON.stringify({ text: MARKER }), null)).status).toBe(400);
      const big = JSON.stringify({ envelope: 'x'.repeat(300_000), base: null });
      expect([400, 413]).toContain((await c.f('/api/extra-prompt', { method: 'PUT', body: big })).status);
      expect(await allText()).not.toContain(MARKER);
    });
  }, 30_000);

  it('rejects cross-origin writes', async () => {
    await run(async (c) => {
      const r = await c.f('/api/extra-prompt', { method: 'PUT', headers: { origin: 'http://evil.example' }, body: JSON.stringify({ envelope: sealed(1), base: null }) });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(((await (await c.get()).json()) as { envelope: unknown }).envelope).toBeNull();
    });
  }, 30_000);
});

describe('applyExtraPrompt', () => {
  const story = { prompts: { narrator: 'Base narrator.  \n' } };
  it('appends the text as one field', () => {
    expect(applyExtraPrompt(story, '  ' + MARKER + '  ').prompts.narrator).toBe('Base narrator.\n\n' + MARKER);
  });
  it('leaves the story unchanged when empty', () => {
    expect(applyExtraPrompt(story, '   ')).toBe(story);
  });
});

describe('decideSync', () => {
  const L = (p: Partial<LocalExtra>): LocalExtra => ({ envelope: 'e', updatedAt: 5, base: 5, removed: false, ...p });
  const S = (t: number): ServerExtra => ({ kind: 'some', envelope: 's', updatedAt: t });
  const none: ServerExtra = { kind: 'none' };
  const deleted: ServerExtra = { kind: 'none', deletedAt: 8 };
  it.each([
    [L({ envelope: null, updatedAt: null, base: null }), none, 'noop'],
    [L({ envelope: null, updatedAt: null, base: null }), deleted, 'noop'],
    [L({ envelope: null, updatedAt: null, base: null }), S(9), 'take'],
    [L({}), S(5), 'noop'],
    [L({ updatedAt: 7 }), S(5), 'upload'],
    [L({ updatedAt: 7, base: null }), none, 'upload'],
    [L({ updatedAt: 7 }), deleted, 'upload'],
    [L({}), deleted, 'clear'],
    // the server lost its copy without recording a deletion: put it back rather than lose it here too
    [L({}), none, 'upload'],
    [L({}), S(9), 'take'],
    [L({ updatedAt: 7 }), S(9), 'take'],
    [L({ removed: true }), S(5), 'delete'],
    [L({ removed: true }), S(9), 'take'],
    [L({ removed: true }), none, 'clear'],
    [L({ removed: true }), deleted, 'clear'],
  ] as const)('%#', (local, server, action) => {
    expect(decideSync(local, server).action).toBe(action);
  });
  it('flags a replaced local change', () => {
    expect(decideSync(L({ updatedAt: 7 }), S(9)).replaced).toBe(true);
  });
});
