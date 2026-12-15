import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { createMasterVault, generateStorySecret, MASTER_VAULT_STORAGE_KEY } from '../src/core/masterVault.ts';
import type { StorageLike } from '../src/core/storage.ts';

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
}

let dir = '';
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'sn-mv-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

function remoteFor(port: number) {
  const origin = `http://127.0.0.1:${port}`;
  const req = async (method: string, body?: unknown) => {
    const res = await fetch(`${origin}/api/master-vault`, {
      method,
      headers: { origin, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, json };
  };
  return {
    get: () => req('GET'),
    put: (envelope: string, base: number | null) => req('PUT', { envelope, base }),
    del: (base: number | null) => req('DELETE', { base }),
  };
}

describe('Master Vault encrypted keyring', () => {
  it('encrypts story secrets at rest, unlocks with password or recovery key, rotates password and wipes RAM on lock', async () => {
    const storage = memoryStorage();
    let tick = 1000;
    const mv = createMasterVault({
      storage,
      now: () => ++tick,
      remote: {
        get: async () => ({ status: 200, json: { ok: true, envelope: null, updatedAt: null } }),
        put: async () => ({ status: 200, json: { ok: true, updatedAt: tick } }),
        del: async () => ({ status: 200, json: { ok: true, deletedAt: tick } }),
      },
    });

    const masterPw = 'aurora-lantern-master-42';
    const created = await mv.setup(masterPw, true);
    expect(created.recoveryKey).toBeTruthy();
    expect(mv.getSnapshot().configured).toBe(true);
    expect(mv.getSnapshot().unlocked).toBe(true);

    const s1Secret = generateStorySecret();
    expect(s1Secret.length).toBeGreaterThanOrEqual(40);
    await mv.putStorySecret('story_alpha', s1Secret, 'password');
    expect(mv.getStorySecret('story_alpha')?.secret).toBe(s1Secret);
    expect(mv.getSnapshot().storyCount).toBe(1);

    // At rest in localStorage: strictly ciphertext, never the master password or any story secret.
    const rawStored = storage.getItem(MASTER_VAULT_STORAGE_KEY) ?? '';
    expect(rawStored).toContain('sillynexus.vault');
    expect(rawStored).not.toContain(masterPw);
    expect(rawStored).not.toContain(s1Secret);
    expect(rawStored).not.toContain('story_alpha');

    // Locking immediately drops decrypted secrets from RAM.
    mv.lock();
    expect(mv.getSnapshot().unlocked).toBe(false);
    expect(mv.getStorySecret('story_alpha')).toBeNull();
    expect(mv.hasStorySecret('story_alpha')).toBe(false);

    // Wrong password fails.
    await expect(mv.unlock('wrong-master-password-99')).rejects.toThrow();

    // Recovery key unlocks the exact keyring.
    await mv.unlock(created.recoveryKey!, 'recovery');
    expect(mv.getStorySecret('story_alpha')?.secret).toBe(s1Secret);

    // Rotating the master password preserves every stored story secret.
    const nextPw = 'velvet-harbor-new-master-99';
    await mv.changePassword(masterPw, nextPw, 'password');
    mv.lock();
    await expect(mv.unlock(masterPw)).rejects.toThrow();
    await mv.unlock(nextPw);
    expect(mv.getStorySecret('story_alpha')?.secret).toBe(s1Secret);

    // Removing a story secret updates and persists cleanly.
    await mv.removeStorySecret('story_alpha');
    expect(mv.getStorySecret('story_alpha')).toBeNull();
    expect(mv.getSnapshot().storyCount).toBe(0);

    // Pruning ghost story IDs drops deleted entries while preserving live ones across lock/unlock.
    await mv.putStorySecret('story_live', 'secret-live-1234567890', 'password');
    await mv.putStorySecret('story_ghost_1', 'secret-ghost-1234567890', 'password');
    await mv.putStorySecret('story_ghost_2', 'secret-ghost-2234567890', 'password');
    expect(mv.getLinkedStoryIds().sort()).toEqual(['story_ghost_1', 'story_ghost_2', 'story_live']);
    const pruned = await mv.pruneStorySecrets(new Set(['story_live']));
    expect(pruned).toBe(2);
    expect(mv.getLinkedStoryIds()).toEqual(['story_live']);
    expect(mv.getSnapshot().storyCount).toBe(1);
    mv.lock();
    await mv.unlock(nextPw);
    expect(mv.getLinkedStoryIds()).toEqual(['story_live']);
    expect(mv.getStorySecret('story_ghost_1')).toBeNull();
  }, 30_000);

  it('syncs opaque encrypted Master Vault ciphertext across two devices via /api/master-vault', async () => {
    const app: Server = createApp({ distDir: 'dist', dataDir: dir });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const port = (app.address() as AddressInfo).port;
    try {
      const storageA = memoryStorage();
      const storageB = memoryStorage();
      const mvA = createMasterVault({ storage: storageA, remote: remoteFor(port) });
      const mvB = createMasterVault({ storage: storageB, remote: remoteFor(port) });

      const masterPw = 'sync-master-passphrase-123';
      const secretA = 'story-unique-secret-abcdef123456';
      await mvA.setup(masterPw, false);
      await mvA.putStorySecret('s_sync_1', secretA, 'password');
      expect((await mvA.sync()).ok).toBe(true);

      // Server disk file must be opaque ciphertext with zero plaintext secrets.
      const onDisk = await readFile(join(dir, 'master-vault', 'current.json'), 'utf8');
      expect(onDisk).not.toContain(masterPw);
      expect(onDisk).not.toContain(secretA);
      expect(onDisk).not.toContain('s_sync_1');

      // Second device syncs and unlocks with the same master password.
      expect((await mvB.sync()).ok).toBe(true);
      expect(mvB.getSnapshot().configured).toBe(true);
      expect(mvB.getSnapshot().unlocked).toBe(false);
      await mvB.unlock(masterPw);
      expect(mvB.getStorySecret('s_sync_1')?.secret).toBe(secretA);
    } finally {
      app.closeAllConnections();
      app.close();
    }
  }, 30_000);
});
