/**
 * Master Vault: one Argon2id + AES-256-GCM encrypted keyring that holds per-story and preset secrets.
 *
 * Security model:
 * - Every story remains individually encrypted at rest with its own random data key, AAD and v2 envelope.
 * - The Master Vault itself is an opaque v2 vault envelope (`id: "master-vault"`, Argon2id + AES-256-GCM + optional
 *   256-bit recovery key) synced to `/api/master-vault` strictly as ciphertext.
 * - Neither the master password, the unwrapped CryptoKey, nor any story secret is ever persisted in plaintext;
 *   all decrypted state lives strictly in RAM and is wiped on lock, sign-out, or tab reload.
 */
import { createVault, openVaultWithKey, unlockVault, updateVault } from './vaultCrypto.ts';
import type { SecretKind } from './vaultCrypto.ts';
import { parseEnvelope, serializeEnvelope, type VaultEnvelopeV2 } from './vaultEnvelope.ts';
import { decideSync, type LocalPreset, type ServerPreset, type SyncResult } from './protectedPreset.ts';
import type { StorageLike } from './storage.ts';
import { apiFetch } from '../api.ts';

export const MASTER_VAULT_ID = 'master-vault';
export const MASTER_VAULT_TITLE = 'Master vault';
export const MASTER_VAULT_STORAGE_KEY = 'sillynexus.masterVault.v1';
/** Reinforced Argon2id cost for the Master Vault (64 MiB, 3 passes — max memory within KDF_LIMITS). */
export const MASTER_VAULT_KDF = { m: 65536, t: 3, p: 1 } as const;

export interface MasterStoryEntry {
  secret: string;
  kind: SecretKind;
  addedAt: number;
}

export interface MasterKeyring {
  version: 1;
  stories: Record<string, MasterStoryEntry>;
  presets: {
    extraPrompt?: string;
    savedProtagonist?: string;
    characterLibrary?: string;
  };
  presetUpdatedAt?: Partial<Record<'extraPrompt' | 'savedProtagonist' | 'characterLibrary', number>>;
}

export interface MasterVaultSnapshot {
  configured: boolean;
  unlocked: boolean;
  storyCount: number;
  hasExtraPrompt: boolean;
  hasSavedProtagonist: boolean;
  updatedAt: number | null;
  pendingSync: boolean;
}

export interface MasterVaultRemote {
  get(): Promise<{ status: number; json: Record<string, unknown> }>;
  put(envelope: string, base: number | null): Promise<{ status: number; json: Record<string, unknown> }>;
  del(base: number | null): Promise<{ status: number; json: Record<string, unknown> }>;
}

const emptyLocal = (): LocalPreset => ({ envelope: null, updatedAt: null, base: null, removed: false });
const emptyKeyring = (): MasterKeyring => ({ version: 1, stories: {}, presets: {} });

/** Generates a 256-bit random story password (43 URL-safe ASCII chars, >= PASSWORD_MIN). */
export function generateStorySecret(): string {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function parseMasterEnvelope(text: string | null): VaultEnvelopeV2 | null {
  if (!text) return null;
  const p = parseEnvelope(text);
  if (!p.ok || p.envelope.version !== 2) return null;
  const env = p.envelope;
  if (env.story.id !== MASTER_VAULT_ID || env.story.title !== MASTER_VAULT_TITLE || env.media.length !== 0) return null;
  return env;
}

function parseKeyring(text: string): MasterKeyring {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { throw new Error('The Master Vault data is damaged.'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The Master Vault data is damaged.');
  const o = raw as Record<string, unknown>;
  if (o.version !== 1) throw new Error('Unsupported Master Vault format.');
  const stories: Record<string, MasterStoryEntry> = {};
  if (o.stories && typeof o.stories === 'object' && !Array.isArray(o.stories)) {
    for (const [id, v] of Object.entries(o.stories as Record<string, unknown>)) {
      if (!/^[\w-]{1,64}$/.test(id) || !v || typeof v !== 'object' || Array.isArray(v)) continue;
      const e = v as Record<string, unknown>;
      if (typeof e.secret !== 'string' || !e.secret) continue;
      const kind: SecretKind = e.kind === 'recovery' ? 'recovery' : 'password';
      const addedAt = typeof e.addedAt === 'number' && Number.isFinite(e.addedAt) ? e.addedAt : 0;
      stories[id] = { secret: e.secret, kind, addedAt };
    }
  }
  const presets: MasterKeyring['presets'] = {};
  if (o.presets && typeof o.presets === 'object' && !Array.isArray(o.presets)) {
    const p = o.presets as Record<string, unknown>;
    if (typeof p.extraPrompt === 'string' && p.extraPrompt) presets.extraPrompt = p.extraPrompt;
    if (typeof p.savedProtagonist === 'string' && p.savedProtagonist) presets.savedProtagonist = p.savedProtagonist;
    if (typeof p.characterLibrary === 'string' && p.characterLibrary) presets.characterLibrary = p.characterLibrary;
  }
  const presetUpdatedAt: NonNullable<MasterKeyring['presetUpdatedAt']> = {};
  if (o.presetUpdatedAt && typeof o.presetUpdatedAt === 'object' && !Array.isArray(o.presetUpdatedAt)) {
    const pu = o.presetUpdatedAt as Record<string, unknown>;
    for (const k of ['extraPrompt', 'savedProtagonist', 'characterLibrary'] as const) {
      if (typeof pu[k] === 'number' && Number.isFinite(pu[k])) presetUpdatedAt[k] = pu[k] as number;
    }
  }
  return { version: 1, stories, presets, ...(Object.keys(presetUpdatedAt).length ? { presetUpdatedAt } : {}) };
}

function defaultRemote(): MasterVaultRemote {
  const req = async (method: string, body?: unknown) => {
    const res = await apiFetch(`/api/${MASTER_VAULT_ID}`, {
      method,
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const json: Record<string, unknown> = res.ok ? (await res.json() as Record<string, unknown>) : {};
    return { status: res.status, json };
  };
  return {
    get: () => req('GET'),
    put: (envelope, base) => req('PUT', { envelope, base }),
    del: (base) => req('DELETE', { base }),
  };
}

export interface MasterVaultController {
  subscribe(listener: () => void): () => void;
  getSnapshot(): MasterVaultSnapshot;
  /** Sets up a brand-new Master Vault with one master password and optional recovery key. Opens it immediately. */
  setup(password: string, recovery: boolean): Promise<{ recoveryKey?: string }>;
  /** Unlocks the Master Vault into RAM for this session. */
  unlock(secret: string, kind?: SecretKind): Promise<void>;
  /** Immediately drops the master key and decrypted keyring from RAM. */
  lock(): void;
  /** Rotates the Master Vault data key and master password, preserving all stored story secrets. */
  changePassword(current: string, next: string, kind?: SecretKind): Promise<{ recoveryKey?: string }>;
  /** Stores or updates one story's secret inside the unlocked Master Vault and re-seals immediately. */
  putStorySecret(storyId: string, secret: string, kind?: SecretKind): Promise<void>;
  /** Removes one story's secret from the unlocked Master Vault (e.g. when deleting the story). */
  removeStorySecret(storyId: string): Promise<void>;
  /** Removes ghost story secrets whose story IDs no longer exist in the synced library. Returns how many were pruned. */
  pruneStorySecrets(validIds: ReadonlySet<string>): Promise<number>;
  /** Returns all story IDs currently linked inside the unlocked Master Vault keyring. */
  getLinkedStoryIds(): string[];
  /** Returns the decrypted secret for a story if the Master Vault is unlocked and holds it. */
  getStorySecret(storyId: string): MasterStoryEntry | null;
  hasStorySecret(storyId: string): boolean;
  /** Stores or removes a preset secret (extraPrompt, savedProtagonist, or characterLibrary) inside the unlocked Master Vault. */
  putPresetSecret(which: 'extraPrompt' | 'savedProtagonist' | 'characterLibrary', secret: string | null): Promise<void>;
  getPresetSecret(which: 'extraPrompt' | 'savedProtagonist' | 'characterLibrary'): string | null;
  /** Deletes the Master Vault keyring locally (and propagates deletion on sync). Stories themselves remain intact. */
  removeVault(): void;
  /** Syncs the opaque encrypted Master Vault envelope with the server. */
  sync(): Promise<SyncResult>;
  /** True when a local conflict backup envelope exists after a cross-device password rotation conflict. */
  hasConflictBackup(): boolean;
  /** Decrypts a saved `.conflict` backup envelope and merges any missing/newer story & preset secrets into the unlocked Master Vault. */
  mergeConflictBackup(secret: string, kind?: SecretKind): Promise<{ mergedStories: number }>;
  /** Removes any stored local conflict backup envelope. */
  discardConflictBackup(): void;
  /** Clears only local browser state (used by "Clear this browser"). */
  clearLocal(): void;
}

export function createMasterVault(opts: { storage?: StorageLike; remote?: MasterVaultRemote; now?: () => number } = {}): MasterVaultController {
  const getStorage = (): StorageLike | null => {
    if (opts.storage) return opts.storage;
    try { return globalThis.localStorage ?? null; } catch { return null; }
  };
  const remote = opts.remote ?? defaultRemote();
  const now = opts.now ?? (() => Date.now());
  const listeners = new Set<() => void>();

  // Unlocked session state — strictly in-memory, never persisted.
  let sessionKey: CryptoKey | null = null;
  let sessionEnv: VaultEnvelopeV2 | null = null;
  let sessionRing: MasterKeyring | null = null;
  let sessionGen = 0;
  let writeChain: Promise<void> = Promise.resolve();
  let runningSync: Promise<SyncResult> | null = null;
  let syncRerun = false;
  let deferredServerSync = false;

  function withCrossTabLock<T>(fn: () => Promise<T>): Promise<T> {
    const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: { request<R>(name: string, cb: () => Promise<R>): Promise<R> } }).locks : undefined;
    if (locks && typeof locks.request === 'function') {
      return locks.request('sillynexus.masterVault.v1', fn);
    }
    return fn();
  }

  function loadLocal(): LocalPreset {
    const s = getStorage();
    if (!s) return emptyLocal();
    try {
      const v: Partial<LocalPreset> | null = JSON.parse(s.getItem(MASTER_VAULT_STORAGE_KEY) ?? 'null');
      if (!v || typeof v !== 'object') return emptyLocal();
      const envelope = typeof v.envelope === 'string' && parseMasterEnvelope(v.envelope) ? v.envelope : null;
      return {
        envelope,
        updatedAt: envelope && typeof v.updatedAt === 'number' ? v.updatedAt : null,
        base: typeof v.base === 'number' ? v.base : null,
        removed: !envelope && v.removed === true,
      };
    } catch {
      return emptyLocal();
    }
  }

  let cachedSnap: MasterVaultSnapshot = computeSnapshot(loadLocal());

  function computeSnapshot(l: LocalPreset): MasterVaultSnapshot {
    return {
      configured: l.envelope !== null,
      unlocked: sessionKey !== null && sessionRing !== null,
      storyCount: sessionRing ? Object.keys(sessionRing.stories).length : 0,
      hasExtraPrompt: !!sessionRing?.presets.extraPrompt,
      hasSavedProtagonist: !!sessionRing?.presets.savedProtagonist,
      updatedAt: l.updatedAt,
      pendingSync: l.removed || (!!l.envelope && l.updatedAt !== l.base),
    };
  }

  function emit() {
    cachedSnap = computeSnapshot(loadLocal());
    listeners.forEach((f) => f());
  }

  function saveLocal(l: LocalPreset) {
    const s = getStorage();
    if (s) {
      if (!l.envelope && !l.removed && l.base === null) s.removeItem(MASTER_VAULT_STORAGE_KEY);
      else s.setItem(MASTER_VAULT_STORAGE_KEY, JSON.stringify(l));
    }
    emit();
  }

  function serializeWrite<T>(fn: () => Promise<T>): Promise<T> {
    const next = writeChain.then(fn, fn);
    writeChain = next.then(() => undefined, () => undefined);
    return next;
  }

  async function persistRing(mutate: (ring: MasterKeyring) => boolean): Promise<void> {
    return serializeWrite(() => withCrossTabLock(async () => {
      const myGen = sessionGen;
      const key = sessionKey;
      const curEnv = sessionEnv;
      let baseRing = sessionRing;
      if (!key || !curEnv || !baseRing) throw new Error('Unlock the Master Vault first.');
      const cur = loadLocal();
      const storedEnv = parseMasterEnvelope(cur.envelope);
      const env = storedEnv ?? curEnv;
      // If another tab wrote a newer revision of the Master Vault, decrypt and merge onto it instead of overwriting its keys.
      if (storedEnv && storedEnv.story.updatedAt > curEnv.story.updatedAt) {
        try {
          const reopened = await openVaultWithKey(storedEnv, key, false);
          baseRing = parseKeyring(reopened.storyText);
        } catch {
          throw new Error('Master Vault was updated or rotated in another tab. Lock and unlock it to refresh.');
        }
      }
      if (sessionGen !== myGen) throw new Error('Master Vault was locked while saving.');
      const nextRing: MasterKeyring = {
        version: 1,
        stories: { ...baseRing.stories },
        presets: { ...baseRing.presets },
        ...(baseRing.presetUpdatedAt ? { presetUpdatedAt: { ...baseRing.presetUpdatedAt } } : {}),
      };
      if (!mutate(nextRing)) {
        if (sessionGen === myGen && storedEnv && storedEnv.story.updatedAt > curEnv.story.updatedAt) {
          sessionEnv = storedEnv;
          sessionRing = baseRing;
          emit();
        }
        return;
      }
      const updatedAt = Math.max(now(), env.story.updatedAt + 1);
      const meta = { id: MASTER_VAULT_ID, title: MASTER_VAULT_TITLE, createdAt: env.story.createdAt, updatedAt };
      const sealed = await updateVault(env, key, meta, JSON.stringify(nextRing), new Map(), { verifiedKey: true });
      if (sessionGen !== myGen) throw new Error('Master Vault was locked while saving.');
      // Persist to localStorage BEFORE mutating RAM so QuotaExceededError never leaves unpersisted secrets in RAM.
      saveLocal({ base: cur.base, envelope: serializeEnvelope(sealed), updatedAt, removed: false });
      sessionEnv = sealed as VaultEnvelopeV2;
      sessionRing = nextRing;
      emit();
      void sync();
    }));
  }

  function mergeKeyrings(target: MasterKeyring, incoming: MasterKeyring): { changed: boolean; mergedStories: number } {
    let changed = false;
    let mergedStories = 0;
    for (const [sid, entry] of Object.entries(incoming.stories)) {
      if (!Object.hasOwn(target.stories, sid) || entry.addedAt > target.stories[sid]!.addedAt) {
        target.stories[sid] = entry;
        changed = true;
        mergedStories++;
      }
    }
    const targetTimes = target.presetUpdatedAt ?? {};
    const inTimes = incoming.presetUpdatedAt ?? {};
    for (const k of ['extraPrompt', 'savedProtagonist', 'characterLibrary'] as const) {
      if (!incoming.presets[k]) continue;
      const inAt = inTimes[k] ?? 0;
      const tgtAt = targetTimes[k] ?? 0;
      if (!target.presets[k] || (inAt > tgtAt && incoming.presets[k] !== target.presets[k])) {
        target.presets[k] = incoming.presets[k];
        if (inAt > 0) {
          target.presetUpdatedAt = { ...(target.presetUpdatedAt ?? {}), [k]: inAt };
        }
        changed = true;
      }
    }
    return { changed, mergedStories };
  }

  function serverOf(code: number, json: Record<string, unknown>): ServerPreset | null {
    if (code !== 200 || json.ok !== true) return null;
    if (typeof json.envelope === 'string' && typeof json.updatedAt === 'number' && parseMasterEnvelope(json.envelope)?.story.updatedAt === json.updatedAt) {
      return { kind: 'some', envelope: json.envelope, updatedAt: json.updatedAt };
    }
    if (json.envelope !== null) return null;
    return typeof json.deletedAt === 'number' && Number.isFinite(json.deletedAt) ? { kind: 'none', deletedAt: json.deletedAt } : { kind: 'none' };
  }

  async function runSync(): Promise<SyncResult> {
    let replaced = false;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const got = await remote.get();
        const server = serverOf(got.status, got.json);
        if (!server) return { ok: false, offline: true };

        // Evaluate and commit local/server merge under serializeWrite + cross-tab lock so concurrent writes can never be overwritten.
        const step = await serializeWrite(() => withCrossTabLock(async (): Promise<
          | { done: true; res: SyncResult }
          | { done: false; retry: true }
          | { done: false; retry: false; upload: boolean; local: LocalPreset; base: number | null }
        > => {
          const local = loadLocal();
          const d = decideSync(local, server);
          if (d.replaced) replaced = true;
          if (d.action === 'noop') {
            deferredServerSync = false;
            if (server.kind === 'some' && local.base !== server.updatedAt && local.updatedAt === server.updatedAt) {
              saveLocal({ ...local, base: server.updatedAt });
            }
            return { done: true, res: { ok: true, replaced } };
          }
          if (d.action === 'clear') {
            deferredServerSync = false;
            sessionGen++;
            sessionKey = null; sessionEnv = null; sessionRing = null;
            saveLocal(emptyLocal());
            return { done: true, res: { ok: true, replaced } };
          }
          if (d.action === 'take' && server.kind === 'some') {
            const nextEnv = parseMasterEnvelope(server.envelope);
            const localDirty = !!local.envelope && local.updatedAt !== local.base;
            if (localDirty && !sessionKey) {
              // Locked with unsynced offline keys: NEVER overwrite localStorage before unlocking; defer merge until unlock().
              deferredServerSync = true;
              return { done: true, res: { ok: true, replaced: false } };
            }
            if (localDirty && sessionKey && sessionRing && nextEnv) {
              try {
                const serverOpened = await openVaultWithKey(nextEnv, sessionKey, false);
                const mergedRing = parseKeyring(serverOpened.storyText);
                const { changed } = mergeKeyrings(mergedRing, sessionRing);
                if (changed) {
                  const updatedAt = Math.max(now(), nextEnv.story.updatedAt + 1);
                  const meta = { id: MASTER_VAULT_ID, title: MASTER_VAULT_TITLE, createdAt: nextEnv.story.createdAt, updatedAt };
                  const sealed = await updateVault(nextEnv, sessionKey, meta, JSON.stringify(mergedRing), new Map(), { verifiedKey: true });
                  saveLocal({ base: server.updatedAt, envelope: serializeEnvelope(sealed), updatedAt, removed: false });
                  sessionEnv = sealed as VaultEnvelopeV2;
                  sessionRing = mergedRing;
                  deferredServerSync = false;
                  emit();
                  return { done: false, retry: true };
                }
              } catch {
                // Different master key (password rotated on another device): preserve local encrypted copy under a backup key before taking server envelope.
                try { getStorage()?.setItem(`${MASTER_VAULT_STORAGE_KEY}.conflict`, local.envelope!); } catch { /* best-effort backup */ }
              }
            }
            deferredServerSync = false;
            sessionGen++;
            sessionKey = null; sessionEnv = null; sessionRing = null;
            saveLocal({ envelope: server.envelope, updatedAt: server.updatedAt, base: server.updatedAt, removed: false });
            return { done: true, res: { ok: true, replaced } };
          }
          const upload = d.action === 'upload';
          const base = server.kind === 'some' ? server.updatedAt : null;
          return { done: false, retry: false, upload, local, base };
        }));

        if (step.done) return step.res;
        if (step.retry) continue;

        const r = step.upload ? await remote.put(step.local.envelope!, step.base) : await remote.del(step.base);
        if (r.status === 412) continue;
        if (r.status !== 200 || r.json.ok !== true) return { ok: false, offline: r.status >= 500 || r.status === 401 };

        await serializeWrite(() => withCrossTabLock(async () => {
          const current = loadLocal();
          if (current.envelope === step.local.envelope && current.removed === step.local.removed) {
            saveLocal(step.upload ? { ...step.local, base: step.local.updatedAt } : emptyLocal());
          } else {
            saveLocal({ ...current, base: step.upload ? step.local.updatedAt : null });
          }
        }));
        return { ok: true, replaced };
      }
      return { ok: false };
    } catch {
      return { ok: false, offline: true };
    }
  }

  const sync = (): Promise<SyncResult> => {
    if (runningSync) {
      syncRerun = true;
      return runningSync;
    }
    const loop = async (): Promise<SyncResult> => {
      let last: SyncResult = { ok: true };
      do {
        syncRerun = false;
        last = await runSync();
      } while (syncRerun && last.ok);
      return last;
    };
    runningSync = loop().finally(() => { runningSync = null; });
    return runningSync;
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => cachedSnap,

    async setup(password, recovery) {
      return serializeWrite(() => withCrossTabLock(async () => {
        const myGen = sessionGen;
        const prev = loadLocal();
        if (prev.envelope) throw new Error('A Master Vault already exists. Unlock it instead.');
        const ts = Math.max(now(), (prev.base ?? 0) + 1);
        const ring = emptyKeyring();
        const created = await createVault(
          { id: MASTER_VAULT_ID, title: MASTER_VAULT_TITLE, createdAt: ts, updatedAt: ts },
          JSON.stringify(ring),
          [],
          password,
          recovery,
          { kdf: MASTER_VAULT_KDF },
        );
        if (sessionGen !== myGen) throw new Error('Master Vault setup was cancelled.');
        saveLocal({ base: prev.base, envelope: serializeEnvelope(created.envelope), updatedAt: ts, removed: false });
        sessionKey = created.key;
        sessionEnv = created.envelope;
        sessionRing = ring;
        emit();
        void sync();
        return created.recoveryKey ? { recoveryKey: created.recoveryKey } : {};
      }));
    },

    async unlock(secret, kind = 'password') {
      const myGen = sessionGen;
      const local = loadLocal();
      const env = parseMasterEnvelope(local.envelope);
      if (!env) throw new Error('No Master Vault is set up on this device.');
      const res = await unlockVault(env, secret, kind);
      if (sessionGen !== myGen) {
        throw new Error('Master Vault changed while unlocking. Please try again.');
      }
      const ring = parseKeyring(res.storyText);
      sessionKey = res.key;
      sessionEnv = env;
      sessionRing = ring;
      emit();
      if (deferredServerSync) void sync();
    },

    lock() {
      sessionGen++;
      sessionKey = null;
      sessionEnv = null;
      sessionRing = null;
      emit();
    },

    async changePassword(current, next, kind = 'password') {
      return serializeWrite(() => withCrossTabLock(async () => {
        const myGen = sessionGen;
        const local = loadLocal();
        const env = parseMasterEnvelope(local.envelope);
        if (!env) throw new Error('No Master Vault is set up.');
        const unlocked = await unlockVault(env, current, kind);
        if (sessionGen !== myGen) throw new Error('Master Vault was locked during password change.');
        const after = loadLocal();
        if (after.envelope !== local.envelope) throw new Error('Master Vault was modified in another tab. Try changing the password again.');
        const hadRecovery = env.wraps.some((w) => w.kind === 'recovery');
        const ts = Math.max(now(), env.story.updatedAt + 1);
        const ring = parseKeyring(unlocked.storyText);
        // Rotate to a brand-new random data key (DK) so an older compromised ciphertext + password can never decrypt future story secrets.
        const rotated = await createVault(
          { id: MASTER_VAULT_ID, title: MASTER_VAULT_TITLE, createdAt: env.story.createdAt, updatedAt: ts },
          JSON.stringify(ring),
          [],
          next,
          hadRecovery,
          { kdf: MASTER_VAULT_KDF },
        );
        if (sessionGen !== myGen) throw new Error('Master Vault was locked during password change.');
        saveLocal({ base: local.base, envelope: serializeEnvelope(rotated.envelope), updatedAt: ts, removed: false });
        sessionKey = rotated.key;
        sessionEnv = rotated.envelope;
        sessionRing = ring;
        emit();
        void sync();
        return rotated.recoveryKey ? { recoveryKey: rotated.recoveryKey } : {};
      }));
    },

    async putStorySecret(storyId, secret, kind = 'password') {
      if (!/^[\w-]{1,64}$/.test(storyId)) throw new Error('Invalid story ID.');
      await persistRing((ring) => {
        const prev = ring.stories[storyId];
        if (prev && prev.secret === secret && prev.kind === kind) return false;
        ring.stories[storyId] = { secret, kind, addedAt: now() };
        return true;
      });
    },

    async removeStorySecret(storyId) {
      if (!sessionKey || !sessionRing || !Object.hasOwn(sessionRing.stories, storyId)) return;
      await persistRing((ring) => {
        if (!Object.hasOwn(ring.stories, storyId)) return false;
        delete ring.stories[storyId];
        return true;
      });
    },

    async pruneStorySecrets(validIds) {
      if (!sessionKey || !sessionRing) return 0;
      const ghosts = Object.keys(sessionRing.stories).filter((id) => !validIds.has(id));
      if (!ghosts.length) return 0;
      let removed = 0;
      await persistRing((ring) => {
        for (const id of Object.keys(ring.stories)) {
          if (!validIds.has(id)) {
            delete ring.stories[id];
            removed++;
          }
        }
        return removed > 0;
      });
      return removed;
    },

    getLinkedStoryIds() {
      return sessionKey && sessionRing ? Object.keys(sessionRing.stories) : [];
    },

    getStorySecret(storyId) {
      if (!sessionKey || !sessionRing || !Object.hasOwn(sessionRing.stories, storyId)) return null;
      return sessionRing.stories[storyId]!;
    },

    hasStorySecret(storyId) {
      return !!sessionKey && !!sessionRing && Object.hasOwn(sessionRing.stories, storyId);
    },

    async putPresetSecret(which, secret) {
      await persistRing((ring) => {
        const prev = ring.presets[which];
        const next = secret?.trim() || undefined;
        if (prev === next) return false;
        if (next) ring.presets[which] = next;
        else delete ring.presets[which];
        ring.presetUpdatedAt = { ...(ring.presetUpdatedAt ?? {}), [which]: now() };
        return true;
      });
    },

    getPresetSecret(which) {
      return sessionKey && sessionRing ? (sessionRing.presets[which] ?? null) : null;
    },

    removeVault() {
      sessionGen++;
      sessionKey = null;
      sessionEnv = null;
      sessionRing = null;
      deferredServerSync = false;
      void serializeWrite(() => withCrossTabLock(async () => {
        saveLocal({ ...emptyLocal(), base: loadLocal().base, removed: true });
      })).finally(() => { void sync(); });
    },

    sync,

    hasConflictBackup() {
      return !!getStorage()?.getItem(`${MASTER_VAULT_STORAGE_KEY}.conflict`);
    },

    async mergeConflictBackup(secret, kind = 'password') {
      if (!sessionKey || !sessionRing) throw new Error('Unlock the Master Vault first.');
      const raw = getStorage()?.getItem(`${MASTER_VAULT_STORAGE_KEY}.conflict`);
      if (!raw) return { mergedStories: 0 };
      const env = parseMasterEnvelope(raw);
      if (!env) throw new Error('Saved conflict backup is damaged.');
      const opened = await unlockVault(env, secret, kind);
      const incoming = parseKeyring(opened.storyText);
      let mergedStories = 0;
      await persistRing((ring) => {
        const res = mergeKeyrings(ring, incoming);
        mergedStories = res.mergedStories;
        return res.changed;
      });
      getStorage()?.removeItem(`${MASTER_VAULT_STORAGE_KEY}.conflict`);
      emit();
      return { mergedStories };
    },

    discardConflictBackup() {
      getStorage()?.removeItem(`${MASTER_VAULT_STORAGE_KEY}.conflict`);
      emit();
    },

    clearLocal() {
      sessionGen++;
      sessionKey = null;
      sessionEnv = null;
      sessionRing = null;
      const s = getStorage();
      s?.removeItem(MASTER_VAULT_STORAGE_KEY);
      s?.removeItem(`${MASTER_VAULT_STORAGE_KEY}.conflict`);
      emit();
    },
  };
}

export const masterVault = createMasterVault();
