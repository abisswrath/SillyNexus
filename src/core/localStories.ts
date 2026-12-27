/**
 * Passwordless story store with automatic multi-device server sync (`/api/plain-stories/*`).
 *
 * Lives in its own dedicated IndexedDB (`sillynexus-local-stories`) and server folder (`data/plain/`),
 * completely separate from `sillynexus-vault` (encrypted stories) so encrypted vaults never share
 * storage with plaintext data.
 *
 * Users who don't want passwords or a Master Vault can create, import, play, sync across devices
 * (PC, phone on LAN/Tailscale), and export stories with zero friction — and can encrypt or
 * decrypt any story in either direction at any time.
 */
import type { Story } from './types.ts';
import type { OpenStory, VaultResult } from './vaultTypes.ts';
import { MEDIA_ID_RE, type VaultMediaItem } from './vaultEnvelope.ts';
import { MAX_MEDIA_BYTES, sniffImage, toBase64 } from './media.ts';
import { remapStoryMediaIds } from './mediaRefs.ts';
import { storyStats } from './libraryIndex.ts';
import type { LibraryStory } from './libraryIndex.ts';
import { collectMediaRefs, hydrateStory, SAVE_FORMAT, SAVE_VERSION, type MediaExport } from './storage.ts';
import { newId } from './ids.ts';
import * as api from '../api.ts';
import { detachPolicy } from './appPolicy.ts';

const DB_NAME = 'sillynexus-local-stories';
const DB_VERSION = 1;
const STORY_STORE = 'stories';
const MEDIA_STORE = 'media';
const PENDING_DELETES_KEY = 'sillynexus.plainDeletes.v1';
const PLAIN_SYNC_META_KEY = 'sillynexus.plainSyncMeta.v1';

interface PlainSyncMeta {
  base: Record<string, number>;
  conflicted: Record<string, number>;
  /** Local story revisions written to device storage that have not yet been acknowledged by the server (F01). */
  pending: Record<string, number>;
}

function loadPlainSyncMeta(): PlainSyncMeta {
  try {
    const raw = globalThis.localStorage?.getItem(PLAIN_SYNC_META_KEY);
    if (!raw) return { base: {}, conflicted: {}, pending: {} };
    const p = JSON.parse(raw) as Partial<PlainSyncMeta> | null;
    const nums = (o: unknown): Record<string, number> =>
      o && typeof o === 'object' && !Array.isArray(o)
        ? Object.fromEntries(Object.entries(o as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))) as Record<string, number>
        : {};
    return { base: nums(p?.base), conflicted: nums(p?.conflicted), pending: nums(p?.pending) };
  } catch { return { base: {}, conflicted: {}, pending: {} }; }
}
function savePlainSyncMeta(meta: PlainSyncMeta): void {
  try {
    if (!Object.keys(meta.base).length && !Object.keys(meta.conflicted).length && !Object.keys(meta.pending).length) {
      globalThis.localStorage?.removeItem(PLAIN_SYNC_META_KEY);
    } else {
      globalThis.localStorage?.setItem(PLAIN_SYNC_META_KEY, JSON.stringify(meta));
    }
  } catch { /* ignore */ }
}

function randomHex32(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

function loadPendingDeletes(): Record<string, number> {
  try {
    const raw = globalThis.localStorage?.getItem(PENDING_DELETES_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))) as Record<string, number>;
  } catch { return {}; }
}
function savePendingDeletes(map: Record<string, number>): void {
  try {
    if (!Object.keys(map).length) globalThis.localStorage?.removeItem(PENDING_DELETES_KEY);
    else globalThis.localStorage?.setItem(PENDING_DELETES_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
}

export interface PlainStoryRemote {
  listPlainStories: typeof api.listPlainStories;
  getPlainStory: typeof api.getPlainStory;
  putPlainStory: typeof api.putPlainStory;
  deletePlainStory: typeof api.deletePlainStory;
  missingPlainMedia: typeof api.missingPlainMedia;
  putPlainMedia: typeof api.putPlainMedia;
  getPlainMedia: typeof api.getPlainMedia;
}

export interface LocalStoryMeta extends LibraryStory {
  turns: number;
  cover?: string;
  /** Where this passwordless story is currently stored. */
  stored?: 'device' | 'both';
}

export interface LocalStorySnapshot {
  ready: boolean;
  remote: boolean;
  stories: LocalStoryMeta[];
  open: OpenStory | null;
}

export interface LocalStoryBackend {
  list(): Promise<LocalStoryMeta[]>;
  getStory(id: string): Promise<Story | null>;
  putStory(story: Story): Promise<void>;
  /** Fills in the numbers of a story saved before the library kept them. Never touches the story. */
  recount?(id: string): Promise<void>;
  deleteStory(id: string): Promise<void>;
  getMedia(storyId: string, mediaId: string): Promise<{ type: string; bytes: Uint8Array } | null>;
  listMedia(storyId: string): Promise<Array<{ id: string; type: string; bytes: Uint8Array }>>;
  putMedia(storyId: string, mediaId: string, type: string, bytes: Uint8Array): Promise<void>;
  deleteMedia(storyId: string, mediaIds?: string[]): Promise<void>;
  clear(): Promise<void>;
}

const ok = <T>(value: T): VaultResult<T> => ({ ok: true, value });
const err = (message: string, code: 'io' | 'invalid-input' | 'not-found' | 'locked' = 'io'): VaultResult<never> => ({ ok: false, code, message });

function randomHex(bytes: number): string {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function metaOf(story: Story): LocalStoryMeta {
  return {
    id: story.id,
    title: story.title.slice(0, 200) || 'Untitled story',
    createdAt: story.createdAt,
    updatedAt: story.updatedAt,
    ...storyStats(story),
    ...(story.cover ? { cover: story.cover } : {}),
  };
}

export function createMemoryLocalStoryBackend(): LocalStoryBackend {
  const stories = new Map<string, string>();
  const media = new Map<string, { storyId: string; id: string; type: string; bytes: Uint8Array }>();
  const key = (sid: string, mid: string) => `${sid}/${mid}`;
  return {
    async list() {
      const out: LocalStoryMeta[] = [];
      for (const raw of stories.values()) {
        const s = hydrateStory(JSON.parse(raw));
        if (s) out.push(metaOf(s));
      }
      return out.sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async getStory(id) {
      const raw = stories.get(id);
      if (!raw) return null;
      return hydrateStory(JSON.parse(raw));
    },
    async putStory(story) {
      stories.set(story.id, JSON.stringify(story));
    },
    async deleteStory(id) {
      stories.delete(id);
      for (const [k, v] of media) if (v.storyId === id) media.delete(k);
    },
    async getMedia(storyId, mediaId) {
      const m = media.get(key(storyId, mediaId));
      return m ? { type: m.type, bytes: new Uint8Array(m.bytes) } : null;
    },
    async listMedia(storyId) {
      const out: Array<{ id: string; type: string; bytes: Uint8Array }> = [];
      for (const v of media.values()) if (v.storyId === storyId) out.push({ id: v.id, type: v.type, bytes: new Uint8Array(v.bytes) });
      return out;
    },
    async putMedia(storyId, mediaId, type, bytes) {
      media.set(key(storyId, mediaId), { storyId, id: mediaId, type, bytes: new Uint8Array(bytes) });
    },
    async deleteMedia(storyId, mediaIds) {
      if (!mediaIds) {
        for (const [k, v] of media) if (v.storyId === storyId) media.delete(k);
        return;
      }
      for (const mid of mediaIds) media.delete(key(storyId, mid));
    },
    async clear() {
      stories.clear();
      media.clear();
    },
  };
}

function createIdbLocalStoryBackend(): LocalStoryBackend {
  const openDb = () => new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('Browser storage is unavailable.'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORY_STORE)) db.createObjectStore(STORY_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(MEDIA_STORE)) {
        db.createObjectStore(MEDIA_STORE, { keyPath: 'key' }).createIndex('storyId', 'storyId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB open failed.'));
  });

  async function run<T>(storeNames: string | string[], mode: IDBTransactionMode, fn: (tx: IDBTransaction, done: (v: T) => void) => void): Promise<T> {
    const db = await openDb();
    try {
      return await new Promise<T>((resolve, reject) => {
        let value: T;
        const tx = db.transaction(storeNames, mode);
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
        tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
        fn(tx, (v) => { value = v; });
      });
    } finally {
      db.close();
    }
  }

  type StoryRow = { id: string; meta: LocalStoryMeta; json: string };
  type MediaRow = { key: string; storyId: string; id: string; type: string; bytes: Uint8Array };

  return {
    list: () => run<LocalStoryMeta[]>(STORY_STORE, 'readonly', (tx, done) => {
      const out: LocalStoryMeta[] = [];
      const cur = tx.objectStore(STORY_STORE).openCursor();
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) {
          const row = c.value as StoryRow;
          if (row?.meta) out.push(row.meta);
          c.continue();
        } else {
          done(out.sort((a, b) => b.updatedAt - a.updatedAt));
        }
      };
    }).catch(() => []),
    getStory: (id) => run<Story | null>(STORY_STORE, 'readonly', (tx, done) => {
      const g = tx.objectStore(STORY_STORE).get(id);
      g.onsuccess = () => {
        const row = g.result as StoryRow | undefined;
        try { done(row?.json ? hydrateStory(JSON.parse(row.json)) : null); }
        catch { done(null); }
      };
    }).catch(() => null),
    putStory: (story) => run<void>(STORY_STORE, 'readwrite', (tx, done) => {
      tx.objectStore(STORY_STORE).put({ id: story.id, meta: metaOf(story), json: JSON.stringify(story) } satisfies StoryRow);
      done(undefined);
    }),
    recount: (id) => run<void>(STORY_STORE, 'readwrite', (tx, done) => {
      const store = tx.objectStore(STORY_STORE), g = store.get(id);
      g.onsuccess = () => {
        const row = g.result as StoryRow | undefined;
        try {
          const story = row?.json ? hydrateStory(JSON.parse(row.json)) : null;
          if (row && story) store.put({ ...row, meta: metaOf(story) } satisfies StoryRow);
        } catch { /* a damaged story keeps what is known about it */ }
      };
      done(undefined);
    }),
    deleteStory: (id) => run<void>([STORY_STORE, MEDIA_STORE], 'readwrite', (tx, done) => {
      tx.objectStore(STORY_STORE).delete(id);
      const cur = tx.objectStore(MEDIA_STORE).index('storyId').openCursor(IDBKeyRange.only(id));
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) { c.delete(); c.continue(); } else done(undefined);
      };
    }),
    getMedia: (storyId, mediaId) => run<{ type: string; bytes: Uint8Array } | null>(MEDIA_STORE, 'readonly', (tx, done) => {
      const g = tx.objectStore(MEDIA_STORE).get(`${storyId}/${mediaId}`);
      g.onsuccess = () => {
        const r = g.result as MediaRow | undefined;
        done(r?.bytes instanceof Uint8Array ? { type: r.type, bytes: new Uint8Array(r.bytes) } : null);
      };
    }).catch(() => null),
    listMedia: (storyId) => run<Array<{ id: string; type: string; bytes: Uint8Array }>>(MEDIA_STORE, 'readonly', (tx, done) => {
      const out: Array<{ id: string; type: string; bytes: Uint8Array }> = [];
      const cur = tx.objectStore(MEDIA_STORE).index('storyId').openCursor(IDBKeyRange.only(storyId));
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) {
          const r = c.value as MediaRow;
          if (r?.bytes instanceof Uint8Array) out.push({ id: r.id, type: r.type, bytes: new Uint8Array(r.bytes) });
          c.continue();
        } else done(out);
      };
    }).catch(() => []),
    putMedia: (storyId, mediaId, type, bytes) => run<void>(MEDIA_STORE, 'readwrite', (tx, done) => {
      tx.objectStore(MEDIA_STORE).put({ key: `${storyId}/${mediaId}`, storyId, id: mediaId, type, bytes: bytes.slice() } satisfies MediaRow);
      done(undefined);
    }),
    deleteMedia: (storyId, mediaIds) => run<void>(MEDIA_STORE, 'readwrite', (tx, done) => {
      const st = tx.objectStore(MEDIA_STORE);
      if (mediaIds) {
        for (const mid of mediaIds) st.delete(`${storyId}/${mid}`);
        done(undefined);
      } else {
        const cur = st.index('storyId').openCursor(IDBKeyRange.only(storyId));
        cur.onsuccess = () => { const c = cur.result; if (c) { c.delete(); c.continue(); } else done(undefined); };
      }
    }),
    clear: () => run<void>([STORY_STORE, MEDIA_STORE], 'readwrite', (tx, done) => {
      tx.objectStore(STORY_STORE).clear();
      tx.objectStore(MEDIA_STORE).clear();
      done(undefined);
    }).catch(() => undefined),
  };
}

export interface LocalStoryController {
  subscribe(listener: () => void): () => void;
  getSnapshot(): LocalStorySnapshot;
  start(): Promise<void>;
  /** Enables or disables automatic sync with `/api/plain-stories/*`. Enabling triggers a sync. */
  setRemote(enabled: boolean): void;
  sync(): Promise<void>;
  /**
   * Syncs, then proves that this device and the server hold the same version of a story, and returns its date. A story that
   * was never on a server passes. Ask before deleting something on the strength of what this device has.
   */
  confirmSynced(id: string): Promise<VaultResult<number>>;
  refresh(): Promise<void>;
  create(story: Story, media?: readonly VaultMediaItem[], openNow?: boolean): Promise<VaultResult<string>>;
  open(id: string): Promise<VaultResult>;
  reloadOpen(): Promise<VaultResult>;
  update(epoch: number, story: Story): VaultResult;
  flush(): Promise<VaultResult>;
  close(): Promise<VaultResult>;
  putMedia(epoch: number, file: Blob): Promise<VaultResult<string>>;
  releaseMedia(epoch: number, ids: Iterable<string>): VaultResult<number>;
  mediaUrl(id: string): string | null;
  coverUrl(storyId: string, coverId?: string): string | null;
  duplicate(id: string): Promise<VaultResult<string>>;
  /** `partial` also returns a story whose lost images cannot be found anywhere. Without it nothing can be deleted by mistake. */
  readForMigration(id: string, partial?: boolean): Promise<VaultResult<{ story: Story; media: VaultMediaItem[] }>>;
  exportReadable(id: string): Promise<VaultResult<{ name: string; blob: Blob }>>;
  remove(id: string): Promise<VaultResult>;
  clearDevice(): Promise<void>;
}

export function createLocalStoryController(opts: { backend?: LocalStoryBackend; remote?: PlainStoryRemote | null; saveDelayMs?: number } = {}): LocalStoryController {
  const backend = opts.backend ?? createIdbLocalStoryBackend();
  const remote: PlainStoryRemote | null = opts.remote === undefined ? api : opts.remote;
  const saveDelay = opts.saveDelayMs ?? 600;
  const listeners = new Set<() => void>();
  let snap: LocalStorySnapshot = { ready: false, remote: false, stories: [], open: null };
  // Offset 2_000_000 keeps epochs distinct from vault (1..) and lab (1_000_000..).
  let epoch = 2_000_000;
  let clearGen = 0;
  let editGen = 0;
  let dirty = false;
  let saving: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let remoteOn = false;
  let syncing: Promise<void> | null = null;
  let pendingDeletes: Record<string, number> = loadPendingDeletes();
  let syncMeta: PlainSyncMeta = loadPlainSyncMeta();
  const syncedIds = new Set<string>(Object.keys(syncMeta.base));
  const conflictedIds = new Set<string>(Object.keys(syncMeta.conflicted));
  const deleteGen = new Map<string, number>();
  let openSeq = 0;
  let uploadChain: Promise<void> = Promise.resolve();
  const urls = new Map<string, string>();
  const coverUrls = new Map<string, string>();
  let started = false;

  const persistMeta = () => savePlainSyncMeta(syncMeta);
  const setBase = (id: string, rev: number) => {
    syncMeta = { ...syncMeta, base: { ...syncMeta.base, [id]: rev } };
    syncedIds.add(id);
    persistMeta();
  };
  const setConflicted = (id: string, rev: number) => {
    syncMeta = { ...syncMeta, conflicted: { ...syncMeta.conflicted, [id]: rev } };
    conflictedIds.add(id);
    persistMeta();
  };
  const clearConflicted = (id: string) => {
    if (!conflictedIds.has(id)) return;
    conflictedIds.delete(id);
    const { [id]: _removed, ...rest } = syncMeta.conflicted;
    syncMeta = { ...syncMeta, conflicted: rest };
    persistMeta();
  };
  const hasPending = (id: string) => Object.hasOwn(syncMeta.pending, id);
  const setPending = (id: string, rev: number) => {
    syncMeta = { ...syncMeta, pending: { ...syncMeta.pending, [id]: rev } };
    persistMeta();
  };
  /** Only clears pending if the server ACK matches the exact local revision still awaiting delivery. */
  const clearPendingIfMatches = (id: string, ackedRev: number) => {
    if (syncMeta.pending[id] !== ackedRev) return;
    const { [id]: _removed, ...rest } = syncMeta.pending;
    syncMeta = { ...syncMeta, pending: rest };
    persistMeta();
  };
  const clearPendingForce = (id: string) => {
    if (!Object.hasOwn(syncMeta.pending, id)) return;
    const { [id]: _removed, ...rest } = syncMeta.pending;
    syncMeta = { ...syncMeta, pending: rest };
    persistMeta();
  };
  const forgetMeta = (id: string) => {
    syncedIds.delete(id);
    conflictedIds.delete(id);
    const { [id]: _b, ...base } = syncMeta.base;
    const { [id]: _c, ...conflicted } = syncMeta.conflicted;
    const { [id]: _p, ...pending } = syncMeta.pending;
    syncMeta = { base, conflicted, pending };
    persistMeta();
  };

  const markPendingDelete = (id: string) => {
    pendingDeletes = { ...pendingDeletes, [id]: Date.now() };
    savePendingDeletes(pendingDeletes);
  };
  const clearPendingDelete = (id: string) => {
    if (!Object.hasOwn(pendingDeletes, id)) return;
    const { [id]: _removed, ...rest } = pendingDeletes;
    pendingDeletes = rest;
    savePendingDeletes(pendingDeletes);
  };

  const emit = () => { listeners.forEach((l) => l()); };
  const set = (patch: Partial<LocalStorySnapshot>) => { snap = { ...snap, ...patch }; emit(); };
  const patchOpen = (f: (o: OpenStory) => OpenStory) => { if (snap.open) set({ open: f(snap.open) }); };

  function revokeOpenUrls() {
    for (const u of urls.values()) { try { URL.revokeObjectURL(u); } catch { /* ignore */ } }
    urls.clear();
  }

  function makeUrl(bytes: Uint8Array, type: string): string | null {
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return null;
    try { return URL.createObjectURL(new Blob([bytes as BlobPart], { type })); }
    catch { return null; }
  }

  async function pushOne(story: Story, mediaList?: readonly { id: string; type: string; bytes: Uint8Array }[], force = false): Promise<{ ok: boolean; status?: number }> {
    if (!remoteOn || !remote) return { ok: false };
    const startDelGen = deleteGen.get(story.id) ?? 0;
    try {
      const refs = [...collectMediaRefs(story)];
      if (refs.length > 0) {
        const miss = await remote.missingPlainMedia(story.id, refs);
        if (!miss.ok || (deleteGen.get(story.id) ?? 0) !== startDelGen) return { ok: false, status: miss.ok ? 0 : miss.status };
        if (miss.missing.length > 0) {
          const map = mediaList ? new Map(mediaList.map((m) => [m.id, m])) : null;
          for (const mid of miss.missing) {
            if ((deleteGen.get(story.id) ?? 0) !== startDelGen) return { ok: false };
            const item = map?.get(mid) ?? (await backend.getMedia(story.id, mid));
            // An image lost on this device must not keep the whole story off the server forever.
            if (!item) continue;
            const uploaded = await remote.putPlainMedia(story.id, mid, item.type, item.bytes);
            if (!uploaded) return { ok: false };
          }
        }
      }
      if ((deleteGen.get(story.id) ?? 0) !== startDelGen) return { ok: false };
      const base = force ? undefined : syncMeta.base[story.id];
      const r = await remote.putPlainStory(story.id, story, force, base);
      if (r.ok) {
        if ((deleteGen.get(story.id) ?? 0) === startDelGen) {
          setBase(story.id, r.updatedAt);
          clearPendingIfMatches(story.id, story.updatedAt);
          clearConflicted(story.id);
        }
        return { ok: true };
      }
      return { ok: false, status: r.status };
    } catch {
      return { ok: false };
    }
  }

  async function pullStoryFromServer(id: string, startClearGen: number): Promise<Story | null> {
    if (!remoteOn || !remote) return null;
    const startEditGen = editGen;
    const startDelGen = deleteGen.get(id) ?? 0;
    const got = await remote.getPlainStory(id);
    if (!got.ok || clearGen !== startClearGen || (deleteGen.get(id) ?? 0) !== startDelGen || Object.hasOwn(pendingDeletes, id)) return null;
    const hydrated = hydrateStory(got.story);
    if (!hydrated) return null;
    // Fetch any referenced images not yet cached locally (cover + scenes + portraits).
    const refs = [...collectMediaRefs(hydrated)];
    const pulledBlobs: Array<{ id: string; type: string; bytes: Uint8Array }> = [];
    for (const mid of refs) {
      const exists = await backend.getMedia(id, mid);
      if (clearGen !== startClearGen || (deleteGen.get(id) ?? 0) !== startDelGen) return null;
      if (!exists) {
        const img = await remote.getPlainMedia(id, mid);
        if (clearGen !== startClearGen || (deleteGen.get(id) ?? 0) !== startDelGen) return null;
        if (img) {
          await backend.putMedia(id, mid, img.type, img.bytes);
          pulledBlobs.push({ id: mid, ...img });
        }
      }
    }
    // Never overwrite a story the user edited, deleted, or is saving while this GET was in flight.
    if (clearGen !== startClearGen || (deleteGen.get(id) ?? 0) !== startDelGen || Object.hasOwn(pendingDeletes, id)) return null;
    if (snap.open?.id === id && (dirty || saving || conflictedIds.has(id) || editGen !== startEditGen)) return null;
    await backend.putStory(hydrated);
    setBase(id, hydrated.updatedAt);
    clearPendingForce(id);
    clearConflicted(id);
    if (snap.open?.id === id) {
      for (const b of pulledBlobs) {
        const prev = urls.get(b.id);
        if (prev) { try { URL.revokeObjectURL(prev); } catch { /* ignore */ } }
        const u = makeUrl(b.bytes, b.type);
        if (u) urls.set(b.id, u);
      }
    }
    return hydrated;
  }

  async function runSync(): Promise<void> {
    if (!remoteOn || !remote) return;
    const myClearGen = clearGen;
    try {
      // Wait for any in-flight local save/upload to settle so we see its conflict/ACK status before pulling.
      if (saving) await saving.catch(() => undefined);
      await uploadChain.catch(() => undefined);
      if (!remoteOn || clearGen !== myClearGen) return;
      // 0) Replay any offline deletions before pulling so deleted stories cannot be resurrected.
      for (const [delId, delAt] of Object.entries(pendingDeletes)) {
        if (!remoteOn || clearGen !== myClearGen) return;
        const delRes = await remote.deletePlainStory(delId);
        if (delRes.ok || delRes.status === 404) {
          if (pendingDeletes[delId] === delAt) clearPendingDelete(delId);
        }
      }

      if (!remoteOn || clearGen !== myClearGen) return;
      const listed = await remote.listPlainStories();
      if (!listed.ok || !remoteOn || clearGen !== myClearGen) return;
      const local = await backend.list();
      if (!remoteOn || clearGen !== myClearGen) return;
      const localMap = new Map(local.map((m) => [m.id, m]));
      const remoteMap = new Map(listed.stories.map((m) => [m.id, m]));
      const deletedMap = new Map(listed.deleted.map((d) => [d.id, d.at]));

      // 1) Pull new or newer stories from server
      for (const rm of listed.stories) {
        if (!remoteOn || clearGen !== myClearGen) return;
        if (Object.hasOwn(pendingDeletes, rm.id)) continue;
        syncedIds.add(rm.id);
        const lm = localMap.get(rm.id);
        if (!lm || rm.updatedAt > lm.updatedAt) {
          if (conflictedIds.has(rm.id) || hasPending(rm.id) || (snap.open?.id === rm.id && (dirty || saving))) {
            if (lm && hasPending(rm.id)) setConflicted(rm.id, lm.updatedAt);
            if (snap.open?.id === rm.id) patchOpen((x) => ({ ...x, newer: true }));
            continue;
          }
          const pulled = await pullStoryFromServer(rm.id, myClearGen);
          if (!remoteOn || clearGen !== myClearGen) return;
          if (pulled && snap.open?.id === rm.id && !dirty && !saving && !conflictedIds.has(rm.id)) {
            set({ open: { ...snap.open, story: pulled, newer: false } });
          }
        } else if (lm.updatedAt === rm.updatedAt && syncMeta.base[rm.id] !== rm.updatedAt) {
          setBase(rm.id, rm.updatedAt);
        }
      }

      // 2) Push local-only or newer local stories, respecting server tombstones
      for (const lm of local) {
        if (!remoteOn || clearGen !== myClearGen) return;
        const rm = remoteMap.get(lm.id);
        if (!rm) {
          const delAt = deletedMap.get(lm.id);
          if (delAt !== undefined && delAt >= lm.updatedAt) {
            // Respect server tombstone unless local has unacknowledged or conflicted edits (F01).
            if (conflictedIds.has(lm.id) || hasPending(lm.id) || (snap.open?.id === lm.id && dirty)) {
              setConflicted(lm.id, lm.updatedAt);
              if (snap.open?.id === lm.id) patchOpen((x) => ({ ...x, newer: true }));
              continue;
            }
            if (snap.open?.id === lm.id) {
              epoch++;
              revokeOpenUrls();
              set({ open: null });
            }
            await backend.deleteStory(lm.id);
            forgetMeta(lm.id);
            continue;
          }
          const st = await backend.getStory(lm.id);
          if (st && remoteOn && clearGen === myClearGen) await pushOne(st);
        } else if (lm.updatedAt > rm.updatedAt || (hasPending(lm.id) && !conflictedIds.has(lm.id))) {
          const st = await backend.getStory(lm.id);
          if (st && remoteOn && clearGen === myClearGen) {
            const pushed = await pushOne(st);
            if (!pushed.ok && pushed.status === 409) {
              setConflicted(lm.id, lm.updatedAt);
              if (snap.open?.id === lm.id) patchOpen((x) => ({ ...x, newer: true }));
            }
          }
        }
      }
      if (clearGen === myClearGen) await refreshList();
    } catch { /* offline: keep local copies */ }
  }

  let listing: Promise<void> | null = null;
  let listStale = false;
  /** A save changes one entry. Reading the list again would load every story in the library. */
  async function refreshEntry(story: Story) {
    if (listing) listStale = true;
    const old = snap.stories.find((m) => m.id === story.id);
    if (!old || old.cover !== story.cover) return refreshList();
    const entry: LocalStoryMeta = { ...metaOf(story), stored: remoteOn && syncedIds.has(story.id) ? 'both' : 'device' };
    set({ stories: [entry, ...snap.stories.filter((m) => m !== old)].sort((a, b) => b.updatedAt - a.updatedAt) });
  }

  /** Resolves once a list read after this call is shown. One being read when something changes is read again, never shown. */
  function refreshList(): Promise<void> {
    listStale = true;
    listing ??= (async () => {
      try { while (listStale) { listStale = false; await readList(); } } finally { listing = null; }
    })();
    return listing;
  }

  async function readList(): Promise<void> {
    const startClearGen = clearGen;
    const rawStories = await backend.list();
    if (clearGen !== startClearGen) return;
    const stories = rawStories.map((m) => ({
      ...m,
      stored: (remoteOn && syncedIds.has(m.id) ? 'both' : 'device') as 'device' | 'both',
    }));
    // Hydrate shelf cover previews for local stories, revoking any replaced URLs on concurrent calls.
    const live = new Set<string>();
    for (const m of stories) {
      if (!m.cover) continue;
      const ck = `${m.id}/${m.cover}`;
      live.add(ck);
      if (!coverUrls.has(ck)) {
        const blob = await backend.getMedia(m.id, m.cover);
        if (clearGen !== startClearGen) return;
        if (blob) {
          const u = makeUrl(blob.bytes, blob.type);
          if (u) {
            const existing = coverUrls.get(ck);
            if (existing) { try { URL.revokeObjectURL(existing); } catch { /* ignore */ } }
            coverUrls.set(ck, u);
          }
        }
      }
    }
    for (const [k, u] of [...coverUrls.entries()]) {
      if (!live.has(k)) {
        try { URL.revokeObjectURL(u); } catch { /* ignore */ }
        coverUrls.delete(k);
      }
    }
    if (listStale) return;
    set({ ready: true, stories });
  }

  /** One story at a time, so a large library can be used meanwhile. */
  async function recountOld() {
    const old = snap.stories.filter((m) => m.tokens === undefined);
    if (!old.length || !backend.recount) return;
    const gen = clearGen;
    for (const m of old) {
      if (clearGen !== gen) return;
      await backend.recount(m.id).catch(() => undefined);
    }
    await refreshList();
  }

  function enqueueBackgroundPush(toSave: Story, at: number) {
    if (!remoteOn) return;
    uploadChain = uploadChain.then(async () => {
      if (!remoteOn) return;
      const pushed = await pushOne(toSave);
      if (!pushed.ok && pushed.status === 409) {
        setConflicted(toSave.id, toSave.updatedAt);
        if (epoch === at && snap.open?.id === toSave.id) {
          patchOpen((x) => ({ ...x, newer: true, save: { state: 'saved', savedAt: Date.now() } }));
        }
        await refreshList();
      } else if (pushed.ok && snap.stories.some((m) => m.id === toSave.id && m.stored !== 'both')) {
        await refreshList();
      }
    }).catch(() => undefined);
  }

  async function save(): Promise<VaultResult> {
    const o = snap.open;
    if (!o) return ok(undefined);
    if (saving) { await saving; return dirty ? save() : ok(undefined); }
    if (!dirty) return ok(undefined);
    dirty = false;
    const at = o.epoch;
    const toSave = o.story;
    const startDelGen = deleteGen.get(toSave.id) ?? 0;
    patchOpen((x) => ({ ...x, save: { ...x.save, state: 'saving' } }));
    let outcome: VaultResult = ok(undefined);
    saving = (async () => {
      try {
        if ((deleteGen.get(toSave.id) ?? 0) !== startDelGen) return;
        // Persist locally to IndexedDB first without blocking on slow network uploads.
        await backend.putStory(toSave);
        // Record durable delivery obligation before clearing dirty so a failed upload (e.g. 503) never loses local edits (F01).
        if (remoteOn) setPending(toSave.id, toSave.updatedAt);
        if (epoch !== at || !snap.open) return;
        patchOpen((x) => ({ ...x, save: dirty ? { state: 'unsaved' } : { state: 'saved', savedAt: Date.now() } }));
        await refreshEntry(toSave);
        enqueueBackgroundPush(toSave, at);
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'Could not save the story.';
        outcome = err(msg);
        if (epoch === at && snap.open) {
          dirty = true;
          patchOpen((x) => ({ ...x, save: { state: 'failed', message: msg } }));
        }
      }
    })();
    try { await saving; } finally { saving = null; }
    return outcome;
  }

  function schedule() {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = null; void save(); }, saveDelay);
  }

  const c: LocalStoryController = {
    subscribe(l) { listeners.add(l); return () => { listeners.delete(l); }; },
    getSnapshot: () => snap,
    async start() {
      if (started) return;
      started = true;
      await refreshList();
      if (remoteOn) void c.sync();
      void recountOld();
    },
    setRemote(enabled) {
      const next = !!enabled && !!remote;
      if (next === remoteOn) return;
      remoteOn = next;
      set({ remote: next });
      if (next) void c.sync();
      else void refreshList();
    },
    async sync() {
      if (!remoteOn || !remote) return;
      syncing ??= runSync().finally(() => { syncing = null; });
      return syncing;
    },
    refresh: refreshList,

    async confirmSynced(id) {
      if (snap.open?.id === id) {
        const flushed = await c.flush();
        if (!flushed.ok) return flushed;
      }
      const here = async () => (await backend.list()).find((m) => m.id === id);
      if (!remoteOn || !remote) {
        const mine = await here();
        if (!mine) return err('That story could not be found.', 'not-found');
        return syncMeta.base[id] === undefined ? ok(mine.updatedAt) : err('Your server cannot be reached, so newer turns from another device could be missed.');
      }
      // A sync already under way may have started before the last change.
      await c.sync();
      await c.sync();
      const listed = await remote.listPlainStories();
      const mine = await here();
      if (!mine) return err('That story could not be found.', 'not-found');
      const theirs = listed.ok ? listed.stories.find((s) => s.id === id) : undefined;
      if (!listed.ok) return err('Your server cannot be reached, so newer turns from another device could be missed.');
      if (theirs?.updatedAt !== mine.updatedAt || conflictedIds.has(id)) return err('This device and your server have different versions of it.');
      return ok(mine.updatedAt);
    },

    async create(story, media = [], openNow = true) {
      if (openNow && snap.open) {
        const r = await c.close();
        if (!r.ok) return r;
      }
      try {
        clearPendingDelete(story.id);
        // Re-key any legacy non-32-hex media IDs (e.g. 64-hex SHA-256 from v1 vaults or legacy saves) to fresh 32-hex IDs.
        const remap = new Map<string, string>();
        const cleanMedia = media.map((m) => {
          if (MEDIA_ID_RE.test(m.id)) return m;
          const nextId = remap.get(m.id) ?? randomHex32();
          remap.set(m.id, nextId);
          return { ...m, id: nextId };
        });
        const remappedStory = remap.size ? remapStoryMediaIds(story, remap) : story;
        const clean: Story = { ...remappedStory, updatedAt: Date.now() };
        for (const m of cleanMedia) await backend.putMedia(clean.id, m.id, m.type, m.bytes);
        await backend.putStory(clean);
        if (remoteOn) {
          setPending(clean.id, clean.updatedAt);
          const pushed = await pushOne(clean, cleanMedia, true);
          if (!pushed.ok && pushed.status === 409) {
            setConflicted(clean.id, clean.updatedAt);
          }
        }
        await refreshList();
        if (openNow) {
          const opened = await c.open(clean.id);
          if (!opened.ok) return opened;
        }
        return ok(clean.id);
      } catch (e) {
        return err(e instanceof Error ? e.message : 'Could not create the story.');
      }
    },

    async open(id) {
      if (snap.open?.id === id) return ok(undefined);
      const seq = ++openSeq;
      if (snap.open) {
        const r = await c.close();
        if (!r.ok) return r;
        if (seq !== openSeq) return ok(undefined);
      }
      let story = await backend.getStory(id);
      if (!story && remoteOn) story = await pullStoryFromServer(id, clearGen);
      if (seq !== openSeq) return ok(undefined);
      if (!story) return err('That story could not be found.', 'not-found');
      // Hydrate any missing image blobs from the server on demand
      const refs = [...collectMediaRefs(story)];
      if (remoteOn && remote) {
        for (const mid of refs) {
          if (seq !== openSeq) return ok(undefined);
          if (!(await backend.getMedia(id, mid))) {
            const img = await remote.getPlainMedia(id, mid);
            if (seq !== openSeq) return ok(undefined);
            if (img) await backend.putMedia(id, mid, img.type, img.bytes);
          }
        }
      }
      const blobs = await backend.listMedia(id);
      if (seq !== openSeq) return ok(undefined);
      revokeOpenUrls();
      for (const b of blobs) {
        const u = makeUrl(b.bytes, b.type);
        if (u) urls.set(b.id, u);
      }
      epoch++;
      dirty = false;
      set({ open: { id, epoch, story, save: { state: 'saved', savedAt: Date.now() }, newer: conflictedIds.has(id), conflicts: [] } });
      return ok(undefined);
    },

    async reloadOpen() {
      const o = snap.open;
      if (!o) return err('No local story is open.', 'not-found');
      const id = o.id;
      if (timer) { clearTimeout(timer); timer = null; }
      if (saving) await saving;
      clearConflicted(id);
      clearPendingForce(id);
      dirty = false;
      let story: Story | null = null;
      if (remoteOn) story = await pullStoryFromServer(id, clearGen);
      if (!story) story = await backend.getStory(id);
      if (!story) {
        epoch++;
        revokeOpenUrls();
        set({ open: null });
        await refreshList();
        return err('That story is no longer on the server.', 'not-found');
      }
      revokeOpenUrls();
      const blobs = await backend.listMedia(id);
      for (const b of blobs) {
        const u = makeUrl(b.bytes, b.type);
        if (u) urls.set(b.id, u);
      }
      epoch++;
      set({ open: { id, epoch, story, save: { state: 'saved', savedAt: Date.now() }, newer: false, conflicts: [] } });
      await refreshList();
      return ok(undefined);
    },

    update(at, story) {
      if (!snap.open || snap.open.epoch !== at) return err('The local story is no longer open.', 'locked');
      editGen++;
      dirty = true;
      set({ open: { ...snap.open, story, save: { state: 'unsaved' } } });
      schedule();
      return ok(undefined);
    },

    async flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      return save();
    },

    async close() {
      if (!snap.open) return ok(undefined);
      // Loop flush until no new dirty edits arrived while writing, then bump epoch so concurrent updates are rejected cleanly.
      while (dirty || saving) {
        const r = await c.flush();
        if (!r.ok) return r;
      }
      epoch++;
      dirty = false;
      revokeOpenUrls();
      set({ open: null });
      return ok(undefined);
    },

    async putMedia(at, file) {
      const o = snap.open;
      if (!o || o.epoch !== at) return err('The local story is no longer open.', 'locked');
      if (file.size > MAX_MEDIA_BYTES) return err('Images must be 8 MB or smaller.', 'invalid-input');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const kind = sniffImage(bytes);
      if (!kind.ok) return err(kind.reason, 'invalid-input');
      const id = randomHex(16);
      await backend.putMedia(o.id, id, kind.type, bytes);
      if (remoteOn && remote) void remote.putPlainMedia(o.id, id, kind.type, bytes);
      if (snap.open?.epoch !== at) return err('The local story is no longer open.', 'locked');
      const u = makeUrl(bytes, kind.type);
      if (u) urls.set(id, u);
      return ok(id);
    },

    releaseMedia(at, ids) {
      const o = snap.open;
      if (!o || o.epoch !== at) return err('The local story is no longer open.', 'locked');
      const refs = collectMediaRefs(o.story);
      const drop: string[] = [];
      for (const id of ids) {
        if (refs.has(id)) continue;
        drop.push(id);
        const u = urls.get(id);
        if (u) { try { URL.revokeObjectURL(u); } catch { /* ignore */ } urls.delete(id); }
      }
      if (drop.length) void backend.deleteMedia(o.id, drop);
      return ok(drop.length);
    },

    mediaUrl(id) {
      return urls.get(id) ?? null;
    },

    coverUrl(storyId, coverId) {
      return coverId ? coverUrls.get(`${storyId}/${coverId}`) ?? null : null;
    },

    async duplicate(id) {
      const src = snap.open?.id === id ? snap.open.story : await backend.getStory(id);
      if (!src) return err('That local story could not be found.', 'not-found');
      const media = await backend.listMedia(id);
      const ts = Date.now();
      const copy: Story = {
        ...structuredClone(src),
        id: newId('s'),
        title: `${src.title} (copy)`.slice(0, 200),
        createdAt: ts,
        updatedAt: ts,
      };
      return c.create(copy, media, false);
    },

    async readForMigration(id, partial = false) {
      if (snap.open?.id === id) {
        const flushed = await c.flush();
        if (!flushed.ok) return flushed;
      }
      const story = snap.open?.id === id ? snap.open.story : await backend.getStory(id);
      if (!story) return err('That story could not be found.', 'not-found');
      // Hydrate any missing referenced images from the server and verify every image is present before allowing destructive migration.
      const refs = [...collectMediaRefs(story)];
      for (const mid of refs) {
        if (!(await backend.getMedia(id, mid)) && remoteOn && remote) {
          const img = await remote.getPlainMedia(id, mid);
          if (img) await backend.putMedia(id, mid, img.type, img.bytes);
        }
      }
      const media = await backend.listMedia(id);
      const have = new Set(media.map((m) => m.id));
      const missing = refs.filter((r) => !have.has(r));
      if (missing.length > 0 && !partial) {
        return err(`${missing.length} image(s) could not be loaded for migration. Nothing was deleted.`);
      }
      return ok({ story: structuredClone(story), media });
    },

    async exportReadable(id) {
      const res = await c.readForMigration(id, true);
      if (!res.ok) return res;
      const { story, media } = res.value;
      const exportedMedia: MediaExport[] = media.map((m) => ({ id: m.id, type: m.type, data: toBase64(m.bytes) }));
      const doc = { format: SAVE_FORMAT, version: SAVE_VERSION, exportedAt: Date.now(), stories: [detachPolicy(story)], media: exportedMedia };
      const slug = story.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'story';
      return ok({ name: `${slug}.sillynexus.json`, blob: new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }) });
    },

    async remove(id) {
      deleteGen.set(id, (deleteGen.get(id) ?? 0) + 1);
      if (snap.open?.id === id) {
        if (timer) { clearTimeout(timer); timer = null; }
        epoch++;
        dirty = false;
        revokeOpenUrls();
        set({ open: null });
      }
      if (saving) await saving.catch(() => undefined);
      await backend.deleteStory(id);
      forgetMeta(id);
      if (remoteOn && remote) {
        const res = await remote.deletePlainStory(id).catch(() => ({ ok: false as const, status: 0, message: 'offline' }));
        if (res.ok || res.status === 404) clearPendingDelete(id);
        else markPendingDelete(id);
      } else {
        // Always record pending delete when offline/signed-out so a previously synced story cannot resurrect on reconnect.
        markPendingDelete(id);
      }
      await refreshList();
      return ok(undefined);
    },

    async clearDevice() {
      clearGen++;
      openSeq++;
      if (timer) { clearTimeout(timer); timer = null; }
      if (saving) await saving.catch(() => undefined);
      await uploadChain.catch(() => undefined);
      if (syncing) await syncing.catch(() => undefined);
      epoch++;
      dirty = false;
      syncMeta = { base: {}, conflicted: {}, pending: {} };
      savePlainSyncMeta(syncMeta);
      syncedIds.clear();
      conflictedIds.clear();
      pendingDeletes = {};
      savePendingDeletes(pendingDeletes);
      revokeOpenUrls();
      for (const u of coverUrls.values()) { try { URL.revokeObjectURL(u); } catch { /* ignore */ } }
      coverUrls.clear();
      await backend.clear();
      set({ open: null, stories: [] });
    },
  };
  return c;
}
