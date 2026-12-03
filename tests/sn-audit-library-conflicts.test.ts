import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../server/library.ts';
import { createVault } from '../src/core/vaultCrypto.ts';
import { serializeEnvelope } from '../src/core/vaultEnvelope.ts';

const PW = 'correct horse battery staple';
const ID = 'aud-a3-story';
let dir = '';
let store: LibraryStore;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'audA3-'));
  store = new LibraryStore(dir);
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

/** Each call encrypts with fresh salts/IVs, so equal metadata still yields different ciphertext. */
async function env(updatedAt: number, text = 'synthetic'): Promise<string> {
  const { envelope } = await createVault({ id: ID, title: 'T', createdAt: 1, updatedAt }, text, [], PW);
  return serializeEnvelope(envelope);
}
const conflictFiles = async () => (await readdir(dir)).filter((n) => n.includes('.conflict-'));

describe('AUD-A3 tied-timestamp saves', () => {
  it('stale-base tie keeps both versions and reports a conflict', async () => {
    expect(await store.put(ID, await env(100), undefined)).toMatchObject({ ok: true, updatedAt: 100 });
    const a = await env(101, 'a');
    const b = await env(101, 'b');
    expect(await store.put(ID, a, 100)).toMatchObject({ ok: true, updatedAt: 101 });
    const r = await store.put(ID, b, 100);
    expect(r).toMatchObject({ ok: true, updatedAt: 101, conflict: { kept: 'incoming' } });
    expect(await conflictFiles()).toHaveLength(1);
  });

  it('all-equal tie with different ciphertext is preserved as a conflict copy', async () => {
    await store.put(ID, await env(100, 'a'), undefined);
    const r = await store.put(ID, await env(100, 'b'), 100);
    expect(r).toMatchObject({ ok: true, conflict: expect.anything() });
    expect(await conflictFiles()).toHaveLength(1);
  });

  it('byte-identical retry stays idempotent', async () => {
    const a = await env(100);
    await store.put(ID, a, undefined);
    expect(await store.put(ID, a, 100)).toEqual({ ok: true, updatedAt: 100 });
    expect(await store.put(ID, a, undefined)).toEqual({ ok: true, updatedAt: 100 });
    expect(await conflictFiles()).toHaveLength(0);
  });

  it('normal newer write with the current base does not conflict', async () => {
    await store.put(ID, await env(100), undefined);
    const r = await store.put(ID, await env(101), 100);
    expect(r).toEqual({ ok: true, updatedAt: 101 });
    expect(await conflictFiles()).toHaveLength(0);
  });

  it('stale-base older/newer writes keep the existing conflict contract', async () => {
    await store.put(ID, await env(200), undefined);
    const older = await store.put(ID, await env(150), 100);
    expect(older).toMatchObject({ ok: true, updatedAt: 200, conflict: { kept: 'server' } });
    const newer = await store.put(ID, await env(300), 100);
    expect(newer).toMatchObject({ ok: true, updatedAt: 300, conflict: { kept: 'incoming' } });
    expect(await conflictFiles()).toHaveLength(2);
  });

  it('concurrent tied PUTs never lose a version', async () => {
    await store.put(ID, await env(100), undefined);
    const [a, b] = [await env(101, 'a'), await env(101, 'b')];
    const rs = await Promise.all([store.put(ID, a, 100), store.put(ID, b, 100)]);
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(rs.filter((r) => r.ok && r.conflict)).toHaveLength(1);
    expect(await conflictFiles()).toHaveLength(1);
  });
});
