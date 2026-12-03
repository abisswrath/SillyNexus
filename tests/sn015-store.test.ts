import { describe, expect, it } from 'vitest';
import { createMemoryBackend, createVaultStore } from '../src/core/vaultStore.ts';
import { hexId } from './sn015-fixtures.ts';

describe('SN-015 vault store blobs', () => {
  it('stores, lists, reads copies and deletes blobs per story', async () => {
    const store = createVaultStore(createMemoryBackend());
    const a = Uint8Array.of(1, 2, 3);
    expect(await store.putBlob('s1', hexId(1), a)).toEqual({ ok: true });
    expect((await store.putBlob('s1', hexId(2), Uint8Array.of(9)) ).ok).toBe(true);
    expect((await store.putBlob('s2', hexId(1), Uint8Array.of(7, 7))).ok).toBe(true);
    a[0] = 99; // caller mutation must not leak into storage
    expect(Array.from((await store.getBlob('s1', hexId(1)))!)).toEqual([1, 2, 3]);
    expect(await store.getBlob('s1', hexId(5))).toBeNull();
    expect((await store.listBlobs('s1')).map((b) => [b.mediaId, b.size])).toEqual([[hexId(1), 3], [hexId(2), 1]]);
    expect(await store.listBlobs()).toHaveLength(3);
    await store.deleteBlobs('s1', [hexId(1), hexId(404)]);
    expect((await store.listBlobs('s1')).map((b) => b.mediaId)).toEqual([hexId(2)]);
    expect(await store.getBlob('s2', hexId(1))).not.toBeNull();
  });

  it('rejects malformed keys and surfaces quota/io failures without losing earlier blobs', async () => {
    const backend = createMemoryBackend();
    const store = createVaultStore(backend);
    expect((await store.putBlob('s1', hexId(1), Uint8Array.of(1))).ok).toBe(true);
    expect((await store.putBlob('s1', '../x', Uint8Array.of(1))).ok).toBe(false);
    expect((await store.putBlob('bad/id', hexId(1), Uint8Array.of(1))).ok).toBe(false);
    backend.failNextBlob('quota');
    expect(await store.putBlob('s1', hexId(2), Uint8Array.of(2))).toMatchObject({ ok: false, reason: 'quota' });
    expect(await store.getBlob('s1', hexId(2))).toBeNull();
    expect((await store.putBlob('s1', hexId(2), Uint8Array.of(2))).ok).toBe(true);
    expect(Array.from((await store.getBlob('s1', hexId(1)))!)).toEqual([1]);
  });
});
