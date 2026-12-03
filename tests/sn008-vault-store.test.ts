import { describe, expect, it } from 'vitest';
import { createVault } from '../src/core/vaultCrypto.ts';
import { serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import { createMemoryBackend, createVaultStore } from '../src/core/vaultStore.ts';
import type { VaultRecord } from '../src/core/vaultStore.ts';

const PW = 'correct horse battery staple';
async function record(updatedAt: number, title = 'T', id = 's1'): Promise<VaultRecord> {
  const { envelope } = await createVault({ id, title, createdAt: 1, updatedAt }, 'x', [], PW);
  return { id, title, updatedAt, envelope: serializeEnvelope(envelope), journal: 'sealed', remnants: [] };
}

describe('SN-008V store', () => {
  it('CAS create/update/delete and metadata-only list', async () => {
    const store = createVaultStore(createMemoryBackend());
    const a = await record(10), b = await record(20);
    expect((await store.put(a, 5)).ok).toBe(false); // null required for create? expected must match absent
    expect((await store.put(a, null)).ok).toBe(true);
    const dup = await store.put(b, null);
    expect(dup).toMatchObject({ ok: false, reason: 'stale', currentUpdatedAt: 10 });
    expect((await store.put(b, 99)).ok).toBe(false);
    expect((await store.put(b, 10)).ok).toBe(true);
    const list = await store.list();
    expect(list).toEqual([{ id: 's1', title: 'T', updatedAt: 20, journal: 'sealed', remnants: [] }]);
    expect(JSON.stringify(list)).not.toContain('envelope');
    expect((await store.get('s1'))?.envelope).toBe(b.envelope);
    expect((await store.delete('s1', 10)).ok).toBe(false);
    expect((await store.delete('s1', 20)).ok).toBe(true);
    expect(await store.get('s1')).toBeNull();
    expect((await store.delete('s1', 20)).ok).toBe(false);
  }, 30000);

  it('concurrent updates: exactly one wins', async () => {
    const store = createVaultStore(createMemoryBackend());
    await store.put(await record(10), null);
    const [x, y] = await Promise.all([store.put(await record(20, 'X'), 10), store.put(await record(30, 'Y'), 10)]);
    expect([x.ok, y.ok].sort()).toEqual([false, true]);
  }, 30000);

  it('quota/io failures surface and keep the last good envelope', async () => {
    const be = createMemoryBackend();
    const store = createVaultStore(be);
    const a = await record(10);
    await store.put(a, null);
    be.failNext('quota');
    expect(await store.put(await record(20), 10)).toMatchObject({ ok: false, reason: 'quota' });
    be.failNext('io');
    expect(await store.put(await record(30), 10)).toMatchObject({ ok: false, reason: 'io' });
    be.failNext('io');
    expect(await store.delete('s1', 10)).toMatchObject({ ok: false, reason: 'io' });
    expect(await store.get('s1')).toEqual(a);
  }, 30000);

  it('rejects records that do not match their envelope or carry free-form remnants', async () => {
    const store = createVaultStore(createMemoryBackend());
    const a = await record(10);
    expect((await store.put({ ...a, title: 'Other' }, null)).ok).toBe(false);
    expect((await store.put({ ...a, remnants: ['private story text'] }, null)).ok).toBe(false);
    expect((await store.put({ ...a, envelope: '{}' }, null)).ok).toBe(false);
    expect(await store.list()).toEqual([]);
  }, 30000);

  it('withLock serializes work per id', async () => {
    const store = createVaultStore(createMemoryBackend());
    const log: string[] = [];
    const job = (n: string) => store.withLock('s1', async () => { log.push(`${n}+`); await new Promise((r) => setTimeout(r, 10)); log.push(`${n}-`); });
    await Promise.all([job('a'), job('b')]);
    expect(log).toEqual(['a+', 'a-', 'b+', 'b-']);
    await expect(store.withLock('s1', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await store.withLock('s1', async () => 7)).toBe(7);
  });
});
