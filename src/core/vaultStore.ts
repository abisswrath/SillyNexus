// SN-008V: durable encrypted-envelope store. IndexedDB 'sillynexus-vault' v1 with atomic compare-and-set.
// Stores only ciphertext envelopes plus public metadata; never plaintext, passwords or keys.
import { VaultError, parseEnvelope } from './vaultEnvelope.ts';

export type VaultJournal = 'native' | 'sealed' | 'local-replaced' | 'complete';
export interface VaultRecord {
  id: string;
  title: string;
  updatedAt: number;
  envelope: string;
  journal: VaultJournal;
  /** Bounded operational codes (e.g. "server-copy") for unresolved readable copies; never private text. */
  remnants: string[];
}
export type VaultListItem = Omit<VaultRecord, 'envelope'>;
export type StoreFailure = 'stale' | 'quota' | 'io';
export type PutResult = { ok: true; record: VaultRecord } | { ok: false; reason: StoreFailure; message: string; currentUpdatedAt?: number | null };
export type DeleteResult = { ok: true } | { ok: false; reason: StoreFailure; message: string; currentUpdatedAt?: number | null };

export type Plan = { action: 'put'; record: VaultRecord } | { action: 'delete' } | { action: 'none' };
export interface BackendError extends Error { kind: StoreFailure }
/** Persistence primitive: `decide` runs synchronously against the current record inside ONE atomic read-modify-write. */
export interface VaultBackend {
  list(): Promise<VaultListItem[]>;
  get(id: string): Promise<VaultRecord | null>;
  mutate(id: string, decide: (current: VaultRecord | null) => Plan): Promise<{ applied: boolean; currentUpdatedAt: number | null }>;
  /** Immutable encrypted image blobs, keyed by story id + media id (SN-015). Never plaintext. */
  putBlob(storyId: string, mediaId: string, bytes: Uint8Array): Promise<void>;
  getBlob(storyId: string, mediaId: string): Promise<Uint8Array | null>;
  /** All blobs (or one story's) with their stored sizes. */
  listBlobs(storyId?: string): Promise<BlobInfo[]>;
  /** Key-only listing of stored media IDs (avoids reading up to 1 GiB of ciphertext into RAM). */
  listBlobIds?(storyId?: string): Promise<Array<{ storyId: string; mediaId: string }>>;
  deleteBlobs(storyId: string, mediaIds: string[]): Promise<void>;
}
export interface BlobInfo { storyId: string; mediaId: string; size: number }

const DB_NAME = 'sillynexus-vault';
const STORE = 'vaults';
const MEDIA_STORE = 'media';
const DB_VERSION = 2;
const JOURNALS = ['native', 'sealed', 'local-replaced', 'complete'];
const ID_RE = /^[\w-]{1,64}$/;
const MEDIA_KEY_ID_RE = /^[0-9a-f]{32}$/;
const blobKey = (storyId: string, mediaId: string) => `${storyId}/${mediaId}`;
function checkBlobKey(storyId: string, mediaId: string): void {
  if (!ID_RE.test(storyId) || !MEDIA_KEY_ID_RE.test(mediaId)) throw backendError('io', 'Invalid media key.');
}
const REMNANT_RE = /^[a-z0-9_.:-]{1,64}$/;

function backendError(kind: StoreFailure, message: string): BackendError {
  return Object.assign(new Error(message), { kind });
}
function classify(e: unknown): BackendError {
  if (e && typeof e === 'object' && 'kind' in e && typeof (e as BackendError).kind === 'string') return e as BackendError;
  const name = (e as { name?: string } | null)?.name;
  if (name === 'QuotaExceededError') return backendError('quota', 'Browser storage is full. Free some space; your previous saved copy is unchanged.');
  return backendError('io', 'Browser storage failed. Your previous saved copy is unchanged.');
}
const meta = ({ envelope: _e, ...rest }: VaultRecord): VaultListItem => rest;

export function validateRecord(r: VaultRecord): VaultRecord {
  const bad = (m: string): never => { throw new VaultError('invalid-input', m); };
  if (!r || typeof r !== 'object') bad('Invalid vault record.');
  if (typeof r.id !== 'string' || !ID_RE.test(r.id)) bad('Invalid vault record id.');
  if (!JOURNALS.includes(r.journal)) bad('Invalid vault journal state.');
  if (!Array.isArray(r.remnants) || r.remnants.length > 32 || !r.remnants.every((x) => typeof x === 'string' && REMNANT_RE.test(x))) bad('Invalid remnant codes.');
  const p = parseEnvelope(r.envelope);
  if (!p.ok) throw new VaultError(p.code, p.message);
  const s = p.envelope.story;
  if (s.id !== r.id || s.title !== r.title || s.updatedAt !== r.updatedAt) bad('Vault record metadata does not match its envelope.');
  return { id: r.id, title: r.title, updatedAt: r.updatedAt, envelope: r.envelope, journal: r.journal, remnants: [...r.remnants] };
}

// ---------- IndexedDB backend ----------
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(backendError('io', 'Browser storage is unavailable.'));
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(MEDIA_STORE)) db.createObjectStore(MEDIA_STORE, { keyPath: 'key' }).createIndex('storyId', 'storyId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(classify(req.error));
    req.onblocked = () => reject(backendError('io', 'Browser storage is blocked by another tab.'));
  });
}

export function createIdbBackend(): VaultBackend {
  async function run<T>(mode: IDBTransactionMode, body: (st: IDBObjectStore, done: (v: T) => void) => void, store = STORE): Promise<T> {
    const db = await openDb();
    try {
      return await new Promise<T>((resolve, reject) => {
        let value: T;
        const tx = db.transaction(store, mode);
        tx.oncomplete = () => resolve(value);
        tx.onerror = () => reject(classify(tx.error));
        tx.onabort = () => reject(classify(tx.error));
        try { body(tx.objectStore(store), (v) => { value = v; }); } catch (e) { try { tx.abort(); } catch { /* already aborted */ } reject(classify(e)); }
      });
    } finally { db.close(); }
  }
  type BlobRow = { key: string; storyId: string; mediaId: string; bytes: Uint8Array };
  return {
    putBlob: (storyId, mediaId, bytes) => run<void>('readwrite', (st, done) => {
      checkBlobKey(storyId, mediaId);
      st.put({ key: blobKey(storyId, mediaId), storyId, mediaId, bytes: bytes.slice() } satisfies BlobRow);
      done(undefined);
    }, MEDIA_STORE),
    getBlob: (storyId, mediaId) => run<Uint8Array | null>('readonly', (st, done) => {
      checkBlobKey(storyId, mediaId);
      const g = st.get(blobKey(storyId, mediaId));
      g.onsuccess = () => { const r = g.result as BlobRow | undefined; done(r?.bytes instanceof Uint8Array ? r.bytes : null); };
    }, MEDIA_STORE),
    listBlobs: (storyId) => run<BlobInfo[]>('readonly', (st, done) => {
      const out: BlobInfo[] = [];
      const c = storyId === undefined ? st.openCursor() : st.index('storyId').openCursor(IDBKeyRange.only(storyId));
      c.onsuccess = () => {
        const cur = c.result;
        if (cur) { const r = cur.value as BlobRow; out.push({ storyId: r.storyId, mediaId: r.mediaId, size: r.bytes?.length ?? 0 }); cur.continue(); } else done(out);
      };
    }, MEDIA_STORE),
    listBlobIds: (storyId) => run<Array<{ storyId: string; mediaId: string }>>('readonly', (st, done) => {
      const out: Array<{ storyId: string; mediaId: string }> = [];
      const c = storyId === undefined ? st.openKeyCursor() : st.index('storyId').openKeyCursor(IDBKeyRange.only(storyId));
      c.onsuccess = () => {
        const cur = c.result;
        if (cur) {
          const pk = String(cur.primaryKey);
          const slash = pk.indexOf('/');
          if (slash > 0) out.push({ storyId: pk.slice(0, slash), mediaId: pk.slice(slash + 1) });
          cur.continue();
        } else done(out);
      };
    }, MEDIA_STORE),
    deleteBlobs: (storyId, mediaIds) => run<void>('readwrite', (st, done) => {
      for (const id of mediaIds) { checkBlobKey(storyId, id); st.delete(blobKey(storyId, id)); }
      done(undefined);
    }, MEDIA_STORE),
    list: () => run<VaultListItem[]>('readonly', (st, done) => {
      const out: VaultListItem[] = [];
      const c = st.openCursor();
      c.onsuccess = () => { const cur = c.result; if (cur) { out.push(meta(cur.value as VaultRecord)); cur.continue(); } else done(out); };
    }),
    get: (id) => run<VaultRecord | null>('readonly', (st, done) => { const g = st.get(id); g.onsuccess = () => done((g.result as VaultRecord | undefined) ?? null); }),
    mutate: (id, decide) => run('readwrite', (st, done) => {
      const g = st.get(id);
      g.onsuccess = () => {
        const cur = (g.result as VaultRecord | undefined) ?? null;
        const plan = decide(cur);
        if (plan.action === 'put') st.put(plan.record);
        else if (plan.action === 'delete') st.delete(id);
        done({ applied: plan.action !== 'none', currentUpdatedAt: cur?.updatedAt ?? null });
      };
    }),
  };
}

// ---------- in-memory backend (focused tests / non-browser use) ----------
export interface MemoryBackend extends VaultBackend { failNext(kind: StoreFailure): void; failNextBlob(kind: StoreFailure): void }
export function createMemoryBackend(): MemoryBackend {
  const rows = new Map<string, VaultRecord>();
  const blobs = new Map<string, { storyId: string; mediaId: string; bytes: Uint8Array }>();
  let pending: StoreFailure | null = null;
  let pendingBlob: StoreFailure | null = null;
  const trip = () => { if (pending) { const k = pending; pending = null; throw backendError(k, k === 'quota' ? 'Browser storage is full.' : 'Browser storage failed.'); } };
  return {
    failNext: (k) => { pending = k; },
    failNextBlob: (k) => { pendingBlob = k; },
    async putBlob(storyId, mediaId, bytes) {
      checkBlobKey(storyId, mediaId);
      if (pendingBlob) { const k = pendingBlob; pendingBlob = null; throw backendError(k, k === 'quota' ? 'Browser storage is full.' : 'Browser storage failed.'); }
      blobs.set(blobKey(storyId, mediaId), { storyId, mediaId, bytes: bytes.slice() });
    },
    async getBlob(storyId, mediaId) { checkBlobKey(storyId, mediaId); return blobs.get(blobKey(storyId, mediaId))?.bytes.slice() ?? null; },
    async listBlobs(storyId) {
      return [...blobs.values()].filter((b) => storyId === undefined || b.storyId === storyId).map((b) => ({ storyId: b.storyId, mediaId: b.mediaId, size: b.bytes.length }));
    },
    async listBlobIds(storyId) {
      return [...blobs.values()].filter((b) => storyId === undefined || b.storyId === storyId).map((b) => ({ storyId: b.storyId, mediaId: b.mediaId }));
    },
    async deleteBlobs(storyId, mediaIds) { for (const id of mediaIds) { checkBlobKey(storyId, id); blobs.delete(blobKey(storyId, id)); } },
    async list() { return [...rows.values()].map((r) => meta(structuredClone(r))); },
    async get(id) { const r = rows.get(id); return r ? structuredClone(r) : null; },
    async mutate(id, decide) {
      const cur = rows.get(id) ?? null;
      const plan = decide(cur ? structuredClone(cur) : null);
      if (plan.action !== 'none') trip();
      if (plan.action === 'put') rows.set(id, structuredClone(plan.record));
      else if (plan.action === 'delete') rows.delete(id);
      return { applied: plan.action !== 'none', currentUpdatedAt: cur?.updatedAt ?? null };
    },
  };
}

// ---------- store ----------
export interface VaultStore {
  list(): Promise<VaultListItem[]>;
  get(id: string): Promise<VaultRecord | null>;
  /** CAS: expectedUpdatedAt null => must not exist; number => must equal the stored updatedAt. */
  put(record: VaultRecord, expectedUpdatedAt: number | null): Promise<PutResult>;
  delete(id: string, expectedUpdatedAt: number): Promise<DeleteResult>;
  /** Encrypted image blobs. Write blobs before the record that references them; delete only after a committed record dropped them. */
  putBlob(storyId: string, mediaId: string, bytes: Uint8Array): Promise<{ ok: true } | { ok: false; reason: StoreFailure; message: string }>;
  getBlob(storyId: string, mediaId: string): Promise<Uint8Array | null>;
  listBlobs(storyId?: string): Promise<BlobInfo[]>;
  listBlobIds(storyId?: string): Promise<Array<{ storyId: string; mediaId: string }>>;
  deleteBlobs(storyId: string, mediaIds: string[]): Promise<void>;
  /** Serializes work per vault id (Web Locks across tabs when available, otherwise in-process). */
  withLock<T>(id: string, fn: () => Promise<T>): Promise<T>;
}

export function createVaultStore(backend: VaultBackend = createIdbBackend()): VaultStore {
  const chains = new Map<string, Promise<unknown>>();
  const fail = (e: unknown) => { const b = classify(e); return { ok: false as const, reason: b.kind, message: b.message }; };
  const staleMsg = 'This story changed elsewhere. Reload it before saving again.';
  return {
    list: () => backend.list(),
    get: (id) => backend.get(id),
    async putBlob(storyId, mediaId, bytes) {
      try { await backend.putBlob(storyId, mediaId, bytes); return { ok: true }; } catch (e) { return fail(e); }
    },
    getBlob: (storyId, mediaId) => backend.getBlob(storyId, mediaId),
    listBlobs: (storyId) => backend.listBlobs(storyId),
    listBlobIds: (storyId) => backend.listBlobIds ? backend.listBlobIds(storyId) : backend.listBlobs(storyId).then((all) => all.map(({ storyId: s, mediaId }) => ({ storyId: s, mediaId }))),
    deleteBlobs: (storyId, mediaIds) => backend.deleteBlobs(storyId, mediaIds),
    async put(record, expected) {
      let rec: VaultRecord;
      try { rec = validateRecord(record); } catch (e) { return { ok: false, reason: 'io', message: e instanceof VaultError ? e.message : 'Invalid vault record.' }; }
      try {
        const r = await backend.mutate(rec.id, (cur) => ((cur?.updatedAt ?? null) === expected ? { action: 'put', record: rec } : { action: 'none' }));
        return r.applied ? { ok: true, record: rec } : { ok: false, reason: 'stale', message: staleMsg, currentUpdatedAt: r.currentUpdatedAt };
      } catch (e) { return fail(e); }
    },
    async delete(id, expected) {
      try {
        const r = await backend.mutate(id, (cur) => (cur && cur.updatedAt === expected ? { action: 'delete' } : { action: 'none' }));
        return r.applied ? { ok: true } : { ok: false, reason: 'stale', message: staleMsg, currentUpdatedAt: r.currentUpdatedAt };
      } catch (e) { return fail(e); }
    },
    withLock(id, fn) {
      const locks = (globalThis.navigator as Navigator | undefined)?.locks;
      if (locks?.request) return locks.request(`sillynexus-vault:${id}`, fn) as Promise<never>;
      const prev = chains.get(id) ?? Promise.resolve();
      const run = prev.then(fn, fn);
      const tail = run.catch(() => undefined);
      chains.set(id, tail);
      void tail.then(() => { if (chains.get(id) === tail) chains.delete(id); });
      return run;
    },
  };
}
