import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { LibraryStore, MAX_MEDIA_BLOB_BYTES } from '../server/library.ts';
import { createVault, createVaultV1 } from '../src/core/vaultCrypto.ts';
import { serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import { hexId, img, meta, nth, PW } from './sn015-fixtures.ts';

const ID = 'story_1';
let dir = '';
let v2: { text: string; blobs: Map<string, Uint8Array>; ids: string[] };
let v1Text = '';

let A = hexId(1);
let B = hexId(2);
const C = hexId(3);

beforeAll(async () => {
  const r = await createVault({ ...meta, id: ID }, JSON.stringify({ cover: A, background: B }), [img(A, 1), img(B, 2)], PW);
  [A, B] = r.envelope.media as [string, string];
  v2 = { text: serializeEnvelope(r.envelope), blobs: r.blobs, ids: [A, B] };
  v1Text = serializeEnvelope((await createVaultV1({ ...meta, id: ID }, 'story text', [img(A, 1)], PW)).envelope);
}, 60_000);
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sn015srv-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const blob = (id: string): Uint8Array<ArrayBuffer> => new Uint8Array(nth([...v2.blobs.entries()].filter(([k]) => k === id), 0)[1]);
/** Same ciphertext with other public metadata and media list: the server never decrypts, so this is a valid opaque record. */
function variant(updatedAt: number, media: string[] = v2.ids, id = ID): string {
  const e = JSON.parse(v2.text) as Record<string, unknown>;
  e.story = { id, title: id, createdAt: 1, updatedAt };
  e.media = media;
  return JSON.stringify(e);
}
const bins = (...ids: string[]) => ids.map((i) => `${i}.bin`).sort();
async function names(sub = ''): Promise<string[]> {
  return (await readdir(join(dir, sub))).sort();
}
async function upload(store: LibraryStore, ids = v2.ids, sid = ID): Promise<void> {
  for (const m of ids) expect((await store.putMedia(sid, m, m === A || m === B ? blob(m) : blob(A))).ok).toBe(true);
}

describe('SN-015 server blob store', () => {
  it('refuses media ids that are not 32 lowercase hex digits (no content hashes)', async () => {
    const store = new LibraryStore(dir, 1 << 20, []);
    for (const bad of ['a'.repeat(64), 'a'.repeat(16), 'a'.repeat(40), 'A'.repeat(32), '../x']) {
      expect(await store.putMedia(ID, bad, blob(A)), bad).toMatchObject({ ok: false, status: 400 });
      expect(await store.getMedia(ID, bad), bad).toMatchObject({ ok: false, status: 400 });
      expect(await store.missingMedia(ID, [bad]), bad).toMatchObject({ ok: false, status: 400 });
    }
    expect(await names()).toEqual([]);
  });
  it('stores blobs immutably: identical bytes are a no-op, different bytes are refused', async () => {
    const store = new LibraryStore(dir, 1 << 20, []);
    const first = await store.putMedia(ID, A, blob(A));
    expect(first).toEqual({ ok: true, created: true });
    expect(await store.putMedia(ID, A, blob(A))).toEqual({ ok: true, created: false });
    const other = await store.putMedia(ID, A, blob(B));
    expect(other).toMatchObject({ ok: false, status: 409, code: 'media_conflict' });
    expect(new Uint8Array(await readFile(join(dir, `${ID}.media`, `${A}.bin`)))).toEqual(blob(A));
    const got = await store.getMedia(ID, A);
    expect(got.ok && new Uint8Array(got.bytes)).toEqual(blob(A));
    expect(await store.getMedia(ID, B)).toMatchObject({ ok: false, status: 404 });
  });

  it('rejects malformed ids and bodies', async () => {
    const store = new LibraryStore(dir, 1 << 20, []);
    expect(await store.putMedia('../x', A, blob(A))).toMatchObject({ ok: false, status: 400 });
    expect(await store.putMedia(ID, 'ZZ', blob(A))).toMatchObject({ ok: false, status: 400 });
    expect(await store.putMedia(ID, '../../etc/passwd', blob(A))).toMatchObject({ ok: false, status: 400 });
    expect(await store.putMedia(ID, A, new Uint8Array(100))).toMatchObject({ ok: false, status: 400, code: 'invalid_media' });
    expect(await store.putMedia(ID, A, new TextEncoder().encode('{"plain":"image"}'))).toMatchObject({ ok: false, status: 400 });
    expect(await store.missingMedia(ID, 'x')).toMatchObject({ ok: false, status: 400 });
    expect(await store.missingMedia(ID, ['../a'])).toMatchObject({ ok: false, status: 400 });
    expect(await names()).toEqual([]);
  });

  it('enforces the per-story quota', async () => {
    const store = new LibraryStore(dir, 1 << 20, [], { maxMediaBytes: blob(A).length * 2 - 1 });
    expect((await store.putMedia(ID, A, blob(A))).ok).toBe(true);
    expect(await store.putMedia(ID, B, blob(B))).toMatchObject({ ok: false, status: 413, code: 'media_quota' });
    expect((await store.putMedia('other', B, blob(B))).ok).toBe(true);
  });

  it('refuses a symlinked media directory', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'sn015out-'));
    try {
      await symlink(elsewhere, join(dir, `${ID}.media`), 'junction');
      const store = new LibraryStore(dir, 1 << 20, []);
      expect(await store.putMedia(ID, A, blob(A))).toMatchObject({ ok: false, status: 500 });
      expect(await store.getMedia(ID, A)).toMatchObject({ ok: false, status: 404 });
      expect(await readdir(elsewhere)).toEqual([]);
    } finally {
      await rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('answers 409 media_missing until every image is present, then stores the story', async () => {
    const store = new LibraryStore(dir, 1 << 20, []);
    const r1 = await store.put(ID, variant(10), undefined);
    expect(r1).toMatchObject({ ok: false, status: 409, code: 'media_missing', missing: [A, B] });
    expect(await names()).toEqual([]);
    await store.putMedia(ID, A, blob(A));
    expect(await store.put(ID, variant(10), undefined)).toMatchObject({ ok: false, code: 'media_missing', missing: [B] });
    expect(await store.missingMedia(ID, [A, B, C])).toEqual({ ok: true, missing: [B, C] });
    await store.putMedia(ID, B, blob(B));
    expect(await store.put(ID, variant(10), undefined)).toEqual({ ok: true, updatedAt: 10 });
    expect((await store.list()).stories.map((s) => s.id)).toEqual([ID]);
  });

  it('keeps the encrypted v1 file as a backup on the first v2 write and never lists it', async () => {
    const store = new LibraryStore(dir, 1 << 20, []);
    await writeFile(join(dir, `${ID}.json`), v1Text, 'utf8');
    const fresh = new LibraryStore(dir, 1 << 20, []);
    await upload(fresh);
    const r = await fresh.put(ID, variant(3000), 2000);
    expect(r.ok).toBe(true);
    expect(await readFile(join(dir, `${ID}.v1-backup.json`), 'utf8')).toBe(v1Text);
    // a later v2 write must not overwrite the backup
    expect((await fresh.put(ID, variant(4000), 3000)).ok).toBe(true);
    expect(await readFile(join(dir, `${ID}.v1-backup.json`), 'utf8')).toBe(v1Text);
    const list = await fresh.list();
    expect(list.stories.map((s) => s.id)).toEqual([ID]);
    expect(list.conflicts).toEqual([]);
    expect(store).toBeDefined();
  });

  it('collects unreferenced blobs only after the grace period and keeps conflict-copy references', async () => {
    const store = new LibraryStore(dir, 1 << 20, [], { mediaGraceMs: 60_000 });
    await upload(store, [A, B, C]);
    expect((await store.put(ID, variant(10, [A, B]), undefined)).ok).toBe(true);
    // C is unreferenced but fresh: kept
    expect(await names(`${ID}.media`)).toEqual(bins(A, B, C));
    const old = new Date(Date.now() - 3_600_000);
    await utimes(join(dir, `${ID}.media`, `${C}.bin`), old, old);
    await utimes(join(dir, `${ID}.media`, `${B}.bin`), old, old);
    // new story drops B; the old text goes to a conflict copy that still references B
    const r = await store.put(ID, variant(20, [A]), 5);
    expect(r).toMatchObject({ ok: true, conflict: { kept: 'incoming' } });
    expect(await names(`${ID}.media`)).toEqual(bins(A, B));
    const copy = (await store.list()).conflicts[0] ?? '';
    const text = await store.getConflict(copy);
    expect(text.ok).toBe(true);
    if (!text.ok) return;
    // removing the conflict copy releases B once it is old enough
    expect((await store.deleteConflict(copy, text.revision)).ok).toBe(true);
    expect(await names(`${ID}.media`)).toEqual(bins(A));
  });

  it('removes the media directory and backup when the story is deleted', async () => {
    const store = new LibraryStore(dir, 1 << 20, [], { mediaGraceMs: 60_000 });
    await upload(store);
    expect((await store.put(ID, variant(10), undefined)).ok).toBe(true);
    expect((await store.delete(ID, 10)).ok).toBe(true);
    const left = await names();
    expect(left).toEqual([`${ID}.deleted.json`]);
  });

  it('keeps blobs a conflict copy still references when the story is deleted', async () => {
    const store = new LibraryStore(dir, 1 << 20, [], { mediaGraceMs: 60_000 });
    await upload(store, [A, B, C]);
    await store.put(ID, variant(10, [A, B]), undefined);
    await store.put(ID, variant(20, [C]), 5);
    expect((await store.delete(ID, 20)).ok).toBe(true);
    expect(await names(`${ID}.media`)).toEqual(bins(A, B));
  });

  it('refuses media_missing on a conflict-copy encryption too', async () => {
    const store = new LibraryStore(dir, 1 << 20, []);
    const r = await store.encryptConflict(`${ID}.conflict-1.json`, variant(10), 'a'.repeat(64));
    expect(r.ok).toBe(false);
  });
});

describe('SN-015 foreign files are never touched (SN-014 coexistence)', () => {
  it('ignores foreign directories and files in list, put, delete and GC', async () => {
    await mkdir(join(dir, 'extra-prompt'));
    await writeFile(join(dir, 'extra-prompt', 'prompt.json'), '{"keep":1}');
    await writeFile(join(dir, 'notes.media'), 'a file named like a media dir');
    await mkdir(join(dir, 'other.media'));
    await writeFile(join(dir, 'other.media', 'readme.txt'), 'foreign');
    await mkdir(join(dir, `${ID}.media`));
    await writeFile(join(dir, `${ID}.media`, 'foreign.txt'), 'foreign inside a story dir');
    const old = new Date(Date.now() - 3_600_000);
    await utimes(join(dir, `${ID}.media`, 'foreign.txt'), old, old);
    const snapshot = async () => ({
      top: await names(),
      extra: await readFile(join(dir, 'extra-prompt', 'prompt.json'), 'utf8'),
      notes: await readFile(join(dir, 'notes.media'), 'utf8'),
      other: await names('other.media'),
    });
    const before = await snapshot();

    const store = new LibraryStore(dir, 1 << 20, [], { mediaGraceMs: 0 });
    expect((await store.list()).stories).toEqual([]);
    await upload(store);
    expect((await store.put(ID, variant(10), undefined)).ok).toBe(true);
    await store.put(ID, variant(20, [A]), 10);
    expect((await store.delete(ID, 20)).ok).toBe(true);

    const after = await snapshot();
    expect(after.extra).toBe(before.extra);
    expect(after.notes).toBe(before.notes);
    expect(after.other).toEqual(before.other);
    expect(after.top.filter((n) => !n.startsWith(ID))).toEqual(before.top.filter((n) => !n.startsWith(ID)));
    expect(await readFile(join(dir, `${ID}.media`, 'foreign.txt'), 'utf8')).toBe('foreign inside a story dir');
    expect((await stat(join(dir, 'other.media'))).isDirectory()).toBe(true);
  });
});

describe('SN-015 HTTP routes', () => {
  async function run(opts: Parameters<typeof createApp>[0], fn: (origin: string) => Promise<void>) {
    const app: Server = createApp({ distDir: 'dist', dataDir: dir, ...opts });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    try {
      await fn(`http://127.0.0.1:${(app.address() as AddressInfo).port}`);
    } finally {
      app.closeAllConnections();
      app.close();
    }
  }
  const octet = { 'content-type': 'application/octet-stream' };

  it('uploads, lists missing, serves the story only once complete, and downloads blobs', async () => {
    await run({}, async (origin) => {
      const h = (extra: Record<string, string> = {}) => ({ origin, ...extra });
      const put = (id: string, body: Uint8Array<ArrayBuffer>) => fetch(`${origin}/api/library/${ID}/media/${id}`, { method: 'PUT', headers: h(octet), body });
      const missing = async (ids: string[]) =>
        (await (await fetch(`${origin}/api/library/${ID}/media/missing`, { method: 'POST', headers: h({ 'content-type': 'application/json' }), body: JSON.stringify({ ids }) })).json()) as { ok: boolean; missing: string[] };
      expect(await missing([A, B])).toEqual({ ok: true, missing: [A, B] });
      const storyPut = () => fetch(`${origin}/api/library/${ID}`, { method: 'PUT', headers: h({ 'content-type': 'application/json' }), body: variant(10) });
      const early = await storyPut();
      expect(early.status).toBe(409);
      const eb = (await early.json()) as { error: { code: string; missing: string[] } };
      expect(eb.error).toMatchObject({ code: 'media_missing', missing: [A, B] });
      expect((await put(A, blob(A))).status).toBe(200);
      expect((await put(B, blob(B))).status).toBe(200);
      expect(await missing([A, B])).toEqual({ ok: true, missing: [] });
      expect((await storyPut()).status).toBe(200);
      const got = await fetch(`${origin}/api/library/${ID}/media/${A}`, { headers: { origin } });
      expect(got.status).toBe(200);
      expect(got.headers.get('content-type')).toBe('application/octet-stream');
      expect(got.headers.get('cache-control')).toBe('no-store');
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(blob(A));
      expect((await fetch(`${origin}/api/library/${ID}/media/${C}`, { headers: { origin } })).status).toBe(404);
      expect((await put(A, blob(B))).status).toBe(409);
    });
  });

  it('enforces content type, size, ids and same-origin rules', async () => {
    await run({}, async (origin) => {
      const url = `${origin}/api/library/${ID}/media/${A}`;
      expect((await fetch(url, { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body: blob(A) })).status).toBe(415);
      expect((await fetch(url, { method: 'PUT', headers: { origin: 'https://evil.example', ...octet }, body: blob(A) })).status).toBe(403);
      expect((await fetch(url, { method: 'PUT', headers: { origin, ...octet }, body: new Uint8Array(MAX_MEDIA_BLOB_BYTES + 1) })).status).toBe(413);
      expect((await fetch(`${origin}/api/library/${ID}/media/not-hex`, { method: 'PUT', headers: { origin, ...octet }, body: blob(A) })).status).toBe(400);
      expect((await fetch(`${origin}/api/library/bad%20id/media/${A}`, { headers: { origin } })).status).toBe(400);
      expect((await fetch(url, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
      expect((await fetch(url, { method: 'DELETE', headers: { origin } })).status).toBe(405);
      expect((await fetch(`${origin}/api/library/${ID}/media/missing`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{"ids":"x"}' })).status).toBe(400);
      // v2 media ids are exactly 32 lowercase hex digits: content hashes (64) and other lengths are refused everywhere
      for (const bad of ['a'.repeat(64), 'a'.repeat(16), 'a'.repeat(40), 'A'.repeat(32)]) {
        expect((await fetch(`${origin}/api/library/${ID}/media/${bad}`, { method: 'PUT', headers: { origin, ...octet }, body: blob(A) })).status, bad).toBe(400);
        expect((await fetch(`${origin}/api/library/${ID}/media/${bad}`, { headers: { origin } })).status, bad).toBe(400);
        expect((await fetch(`${origin}/api/library/${ID}/media/missing`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ ids: [bad] }) })).status, bad).toBe(400);
        expect((await fetch(`${origin}/api/library/${ID}`, { method: 'PUT', headers: { origin, 'content-type': 'application/json' }, body: variant(10, [bad]) })).status, bad).toBe(400);
      }
      expect(await readdir(dir)).toEqual([]);
    });
  });

  it('requires the session when a passphrase is set', async () => {
    await run({ passphrase: 'server passphrase' }, async (origin) => {
      const r = await fetch(`${origin}/api/library/${ID}/media/${A}`, { headers: { origin } });
      expect(r.status).toBe(401);
      const p = await fetch(`${origin}/api/library/${ID}/media/${A}`, { method: 'PUT', headers: { origin, ...octet }, body: blob(A) });
      expect(p.status).toBe(401);
    });
  });
});
