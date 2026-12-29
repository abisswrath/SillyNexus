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
import { UNREADABLE } from './vaultTypes.ts';
import type { OpenStory, VaultResult } from './vaultTypes.ts';
import { MEDIA_ID_RE, type VaultMediaItem } from './vaultEnvelope.ts';
import { MAX_MEDIA_BYTES, mediaArrived, sniffImage, toBase64 } from './media.ts';
import { remapStoryMediaIds } from './mediaRefs.ts';
import { storyStats } from './libraryIndex.ts';
import type { LibraryStory } from './libraryIndex.ts';
import { collectMediaRefs, EXPORT_TOO_LARGE, hydrateStory, MAX_SAVE_BYTES, SAVE_FORMAT, SAVE_VERSION, type MediaExport } from './storage.ts';
import { newId } from './ids.ts';
import { ALL_PARTS, differingParts, keepUnsynced, partNames, SHARED_PARTS } from './playthroughs.ts';
import * as api from '../api.ts';
import { detachPolicy } from './appPolicy.ts';

const DB_NAME = 'sillynexus-local-stories';
const DB_VERSION = 1;
const STORY_STORE = 'stories';
const MEDIA_STORE = 'media';
const PENDING_DELETES_KEY = 'sillynexus.plainDeletes.v1';
const PLAIN_SYNC_META_KEY = 'sillynexus.plainSyncMeta.v1';

interface PlainSyncMeta {
  /** The server's version that the stored one continues. 0: none, as far as this device knows. */
  base: Record<string, number>;
  conflicted: Record<string, number>;
  /** Local story revisions written to device storage that have not yet been acknowledged by the server (F01). */
  pending: Record<string, number>;
  /** Uploads whose answer never came. The server may have stored them all the same. */
  sent: Record<string, number>;
  /** The version of a story whose images are not all on both sides yet. Negative: none has to be sent from here. */
  images: Record<string, number>;
  /** Which parts besides turns the unacknowledged changes touched, as `differingParts` counts them. */
  parts: Record<string, number>;
}

type NoteStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const numbers = (o: unknown): Record<string, number> =>
  o && typeof o === 'object' && !Array.isArray(o)
    ? Object.fromEntries(Object.entries(o as Record<string, unknown>).filter(([, v]) => typeof v === 'number' && Number.isFinite(v))) as Record<string, number>
    : {};
const parseMeta = (raw: unknown): PlainSyncMeta => {
  const m = (raw ?? {}) as Partial<PlainSyncMeta>;
  return { base: numbers(m.base), conflicted: numbers(m.conflicted), pending: numbers(m.pending), sent: numbers(m.sent), images: numbers(m.images), parts: numbers(m.parts) };
};
/** Null when the browser keeps no notes. */
function readNotes<T>(storage: () => NoteStorage | undefined, key: string, parse: (raw: unknown) => T): T | null {
  try {
    const at = storage();
    return at ? parse(JSON.parse(at.getItem(key) ?? 'null')) : null;
  } catch { return null; }
}
function writeNotes(storage: () => NoteStorage | undefined, key: string, value: object, empty: boolean): boolean {
  try {
    if (empty) storage()?.removeItem(key);
    else storage()?.setItem(key, JSON.stringify(value));
    return true;
  } catch { return false; }
}

function randomHex32(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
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
  /** Where this passwordless story is stored. One that is only on the server is brought here when it is opened. */
  stored?: 'device' | 'both' | 'server';
  /** This device has something of it that the server does not: the whole story, its latest changes or an image. */
  unsent?: true;
  /** The server has a newer version, which has not arrived here yet. */
  behind?: true;
}

export interface LocalStorySnapshot {
  ready: boolean;
  remote: boolean;
  /** The server has said which stories it has, so none is missing from `stories`. */
  listed: boolean;
  /** It was asked and did not answer. */
  unreachable: boolean;
  /** Why `stories` may lack some that are stored here. */
  problem?: string;
  stories: LocalStoryMeta[];
  open: OpenStory | null;
}

export interface LocalStoryBackend {
  /** Like every read of a story, throws when this browser's storage cannot be used. That is not an empty library. */
  list(): Promise<LocalStoryMeta[]>;
  /** Null when there is none, or when it is damaged. */
  getStory(id: string): Promise<Story | null>;
  /** The date of the stored copy, null when there is none. Throws when it cannot be read. */
  rev(id: string): Promise<number | null>;
  /** With `over`, writes only if that is still the stored version (null: only if there is none). False when another tab was first. */
  putStory(story: Story, over?: number | null): Promise<boolean>;
  /** Fills in the numbers of a story saved before the library kept them. Never touches the story. */
  recount?(id: string): Promise<void>;
  deleteStory(id: string): Promise<void>;
  getMedia(storyId: string, mediaId: string): Promise<{ type: string; bytes: Uint8Array } | null>;
  /** Which images are stored, without reading them. */
  mediaIds(storyId: string): Promise<string[]>;
  listMedia(storyId: string): Promise<Array<{ id: string; type: string; bytes: Uint8Array }>>;
  putMedia(storyId: string, mediaId: string, type: string, bytes: Uint8Array): Promise<void>;
  deleteMedia(storyId: string, mediaIds?: string[]): Promise<void>;
  clear(): Promise<void>;
}

const ok = <T>(value: T): VaultResult<T> => ({ ok: true, value });
/**
 * A date for the version that follows `rev`. Dates tell versions apart, so they never repeat or go back, even if another
 * device's clock runs ahead. Two devices behind that clock must not choose the same one either.
 */
const after = (rev: number, wanted = Date.now()): number => (wanted > rev ? wanted : rev + 1 + Math.floor(Math.random() * 1000));
const OTHER_TAB = 'This story was also changed in another tab.';
const AGAIN = 'The newer version could not be opened. What you played is still here; try again in a moment.';
const err = (message: string, code: 'io' | 'invalid-input' | 'not-found' | 'locked' | 'too-large' = 'io'): VaultResult<never> => ({ ok: false, code, message });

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
    async rev(id) {
      return (JSON.parse(stories.get(id) ?? 'null') as Story | null)?.updatedAt ?? null;
    },
    async putStory(story, over) {
      if (over !== undefined && over !== ((JSON.parse(stories.get(story.id) ?? 'null') as Story | null)?.updatedAt ?? null)) return false;
      stories.set(story.id, JSON.stringify(story));
      return true;
    },
    async deleteStory(id) {
      stories.delete(id);
      for (const [k, v] of media) if (v.storyId === id) media.delete(k);
    },
    async getMedia(storyId, mediaId) {
      const m = media.get(key(storyId, mediaId));
      return m ? { type: m.type, bytes: new Uint8Array(m.bytes) } : null;
    },
    async mediaIds(storyId) {
      return [...media.values()].filter((v) => v.storyId === storyId).map((v) => v.id);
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
    }),
    getStory: (id) => run<Story | null>(STORY_STORE, 'readonly', (tx, done) => {
      const g = tx.objectStore(STORY_STORE).get(id);
      g.onsuccess = () => {
        const row = g.result as StoryRow | undefined;
        try { done(row?.json ? hydrateStory(JSON.parse(row.json)) : null); }
        catch { done(null); }
      };
    }),
    rev: (id) => run<number | null>(STORY_STORE, 'readonly', (tx, done) => {
      const g = tx.objectStore(STORY_STORE).get(id);
      g.onsuccess = () => done((g.result as StoryRow | undefined)?.meta?.updatedAt ?? null);
    }),
    putStory: (story, over) => {
      const row: StoryRow = { id: story.id, meta: metaOf(story), json: JSON.stringify(story) };
      return run<boolean>(STORY_STORE, 'readwrite', (tx, done) => {
        const store = tx.objectStore(STORY_STORE);
        const write = () => { store.put(row); done(true); };
        if (over === undefined) { write(); return; }
        const g = store.get(story.id);
        g.onsuccess = () => { if (((g.result as StoryRow | undefined)?.meta?.updatedAt ?? null) === over) write(); else done(false); };
      });
    },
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
    mediaIds: (storyId) => run<string[]>(MEDIA_STORE, 'readonly', (tx, done) => {
      const keys = tx.objectStore(MEDIA_STORE).index('storyId').getAllKeys(IDBKeyRange.only(storyId));
      keys.onsuccess = () => done(keys.result.map((k) => String(k).slice(storyId.length + 1)));
    }),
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
  /** While this says yes, the open story is not replaced by a newer version from elsewhere. */
  holdWhile(working: () => boolean): void;
  /** Opens the version saved elsewhere. What was played only here is kept, and the value says where, and what was replaced. */
  reloadOpen(): Promise<VaultResult<string | undefined>>;
  update(epoch: number, story: Story): VaultResult;
  flush(): Promise<VaultResult>;
  /** If another tab saved first, its version is stored and the value says what became of this one, as with `reloadOpen`. */
  close(): Promise<VaultResult<string | undefined>>;
  /** Closes the story without its unsaved changes, for when they cannot be saved. */
  discard(): void;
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

export function createLocalStoryController(opts: { backend?: LocalStoryBackend; remote?: PlainStoryRemote | null; saveDelayMs?: number; storage?: NoteStorage } = {}): LocalStoryController {
  const backend = opts.backend ?? createIdbLocalStoryBackend();
  const remote: PlainStoryRemote | null = opts.remote === undefined ? api : opts.remote;
  const saveDelay = opts.saveDelayMs ?? 600;
  const listeners = new Set<() => void>();
  let snap: LocalStorySnapshot = { ready: false, remote: false, listed: false, unreachable: false, stories: [], open: null };
  // Offset 2_000_000 keeps epochs distinct from vault (1..) and lab (1_000_000..).
  let epoch = 2_000_000;
  let clearGen = 0;
  let editGen = 0;
  let dirty = false;
  let saving: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let remoteOn = false;
  /** The last time the server was asked for its list, it did not answer. */
  let down = false;
  let syncing: Promise<void> | null = null;
  const storage = () => opts.storage ?? globalThis.localStorage;
  let deletions = readNotes(storage, PENDING_DELETES_KEY, numbers) ?? {};
  let syncMeta = readNotes(storage, PLAIN_SYNC_META_KEY, parseMeta) ?? parseMeta(null);
  /** The stories stored here, latest first, and those the server said it has. The library shows both. */
  let onDevice: LocalStoryMeta[] = [];
  let onServer: Map<string, api.RemotePlainStoryMeta> | null = null;
  /** The stored version the open story comes from. */
  let openRev = 0;
  let openFrom: Story | null = null;
  const comesFrom = (story: Story) => { openFrom = story; openRev = story.updatedAt; };
  let held: () => boolean = () => false;
  let reloading: Promise<VaultResult<string | undefined>> | null = null;
  /** Something here would be lost if the open story were replaced now. */
  const working = () => dirty || !!saving || !!reloading || held();
  const deleteGen = new Map<string, number>();
  let openSeq = 0;
  let uploadChain: Promise<void> = Promise.resolve();
  const urls = new Map<string, string>();
  const coverUrls = new Map<string, string>();
  let started = false;

  /** Every tab of this browser writes these notes, so what is stored now counts, not what this tab remembers. */
  let shared = true;
  const notes = () => (syncMeta = (shared ? readNotes(storage, PLAIN_SYNC_META_KEY, parseMeta) : null) ?? syncMeta);
  const mark = (part: keyof PlainSyncMeta, id: string, rev: number | null) => {
    const all = notes(), { [id]: _old, ...rest } = all[part];
    syncMeta = { ...all, [part]: rev === null ? rest : { ...rest, [id]: rev } };
    shared = writeNotes(storage, PLAIN_SYNC_META_KEY, syncMeta, !Object.values(syncMeta).some((x) => Object.keys(x as object).length));
  };
  const baseOf = (id: string): number | undefined => notes().base[id];
  const unanswered = (id: string): number | undefined => notes().sent[id];
  const setBase = (id: string, rev: number) => {
    mark('base', id, rev);
    if (unanswered(id) !== undefined) mark('sent', id, null);
  };
  const hasConflict = (id: string) => Object.hasOwn(notes().conflicted, id);
  const setConflicted = (id: string, rev: number) => mark('conflicted', id, rev);
  const clearConflicted = (id: string) => { if (hasConflict(id)) mark('conflicted', id, null); };
  const hasPending = (id: string) => Object.hasOwn(notes().pending, id);
  const setPending = (id: string, rev: number) => mark('pending', id, rev);
  /** Only clears pending if the server ACK matches the exact local revision still awaiting delivery. */
  const clearPendingIfMatches = (id: string, ackedRev: number) => { if (notes().pending[id] === ackedRev) clearPendingForce(id); };
  const clearPendingForce = (id: string) => {
    if (hasPending(id)) mark('pending', id, null);
    if (Object.hasOwn(notes().parts, id)) mark('parts', id, null);
  };
  /** The stored copy holds changes the server never confirmed, even if the note about them was lost. */
  const unsent = (m: { id: string; updatedAt: number }) => hasPending(m.id) || m.updatedAt > (baseOf(m.id) ?? Infinity);
  const forgetMeta = (id: string) => {
    for (const part of ['base', 'conflicted', 'pending', 'sent', 'images', 'parts'] as const) mark(part, id, null);
  };

  const pendingDeletes = () => (deletions = (shared ? readNotes(storage, PENDING_DELETES_KEY, numbers) : null) ?? deletions);
  const setPendingDelete = (id: string, at: number | null) => {
    const { [id]: _old, ...rest } = pendingDeletes();
    deletions = at === null ? rest : { ...rest, [id]: at };
    shared = writeNotes(storage, PENDING_DELETES_KEY, deletions, !Object.keys(deletions).length);
  };
  /** Not before the version deleted here: a device whose clock runs ahead may have saved it. */
  const markPendingDelete = (id: string, had: number) => setPendingDelete(id, Math.max(Date.now(), had));
  const clearPendingDelete = (id: string) => { if (Object.hasOwn(pendingDeletes(), id)) setPendingDelete(id, null); };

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

  // ---------- images: apart from the stories, so that no turn ever waits for one ----------

  /** The browser has few connections, and saves and the AI's replies need some of them. */
  const IMAGES_AT_ONCE = 4;
  async function each(ids: readonly string[], work: (id: string) => Promise<unknown>, stop: () => boolean): Promise<void> {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(IMAGES_AT_ONCE, ids.length) }, async () => {
      while (next < ids.length && !stop()) await work(ids[next++]!);
    }));
  }
  /** What failed is tried again with the next sync, and after that with longer and longer waits. */
  const waits = new Map<string, { until: number; ms: number }>();
  const wait = (key: string) => {
    const before = waits.get(key), ms = before ? Math.min(600_000, before.ms * 2 || 30_000) : 0;
    waits.set(key, { until: Date.now() + ms, ms });
  };
  const due = (key: string) => Date.now() >= (waits.get(key)?.until ?? 0);
  /** The images of the story that was just opened. The others let them pass. */
  let wanted: Promise<void> | null = null;
  const lacksImages = (story: Story) => [...collectMediaRefs(story)].some((mid) => !urls.has(mid));

  /** True once the image is here, or when it is no longer needed. */
  async function fetchImage(id: string, mid: string): Promise<boolean> {
    const gen = clearGen, del = deleteGen.get(id);
    const gone = () => clearGen !== gen || deleteGen.get(id) !== del;
    const img = remoteOn && remote ? await remote.getPlainMedia(id, mid) : null;
    if (gone()) return true;
    if (!img) return false;
    // Without room for it, it can still be shown until the page closes.
    const kept = await backend.putMedia(id, mid, img.type, img.bytes).then(() => true, () => false);
    if (gone()) { await backend.deleteMedia(id, [mid]); return true; }
    if (snap.open?.id === id && !urls.has(mid)) {
      const u = makeUrl(img.bytes, img.type);
      if (u) { urls.set(mid, u); mediaArrived(); }
    }
    if (onDevice.some((m) => m.id === id && m.cover === mid)) { setCover(`${id}/${mid}`, img); relistSoon(); }
    return kept;
  }

  const uploads = new Map<string, Promise<boolean>>();
  /** False when the server did not take it. An image lost on this device is no reason to try for ever. */
  function sendImage(id: string, mid: string, item?: { type: string; bytes: Uint8Array }): Promise<boolean> {
    const key = `${id}/${mid}`;
    const sending = uploads.get(key) ?? (async () => {
      const img = item ?? await backend.getMedia(id, mid);
      return !img || (remoteOn && !!remote && await remote.putPlainMedia(id, mid, img.type, img.bytes));
    })().catch(() => false).finally(() => { uploads.delete(key); });
    uploads.set(key, sending);
    return sending;
  }

  /** Brings the images this device lacks and sends those the server lacks. What fails stays noted. */
  async function moveImagesOf(story: Story, letOthersPass = false): Promise<void> {
    const { id } = story, gen = clearGen, del = deleteGen.get(id), noted = notes().images[id] ?? null;
    const stop = () => !remoteOn || clearGen !== gen || deleteGen.get(id) !== del;
    const refs = [...collectMediaRefs(story)], stored = new Set(await backend.mediaIds(id));
    const miss = refs.length && remote && !stop() ? await remote.missingPlainMedia(id, refs) : { ok: true as const, missing: [] };
    if (!miss.ok) { wait(id); return; }
    const lacking = new Set(miss.missing), failed: string[] = [];
    // One that neither side has is lost, or another device has not sent it yet.
    await each(refs.filter((mid) => stored.has(mid) === lacking.has(mid)), async (mid) => {
      if (letOthersPass) await wanted;
      if (!await (stored.has(mid) ? sendImage(id, mid) : fetchImage(id, mid))) failed.push(mid);
    }, stop);
    if (stop()) return;
    if (failed.length) wait(id); else waits.delete(id);
    const left = failed.some((mid) => stored.has(mid)) ? story.updatedAt : failed.length ? -story.updatedAt : null;
    // A later version may have brought its own images meanwhile.
    if (left === noted || (notes().images[id] ?? null) !== noted) return;
    mark('images', id, left);
    relistSoon();
  }

  /** While stories are still coming, only covers and the open story get images. */
  let fetching = false;
  async function moveRound(): Promise<void> {
    const gen = clearGen, stop = () => !remoteOn || clearGen !== gen;
    const done = new Set<string>(), ready = (key: string) => !done.has(key) && due(key);
    while (!stop()) {
      await wanted;
      const covers = onDevice.filter((m) => m.cover && onServer?.has(m.id)).map((m) => `${m.id}/${m.cover}`).filter((key) => !coverUrls.has(key) && ready(key));
      if (covers.length) {
        for (const key of covers) done.add(key);
        await each(covers, async (key) => {
          await wanted;
          const at = key.lastIndexOf('/');
          if (await fetchImage(key.slice(0, at), key.slice(at + 1))) waits.delete(key); else wait(key);
        }, stop);
        continue;
      }
      const o = snap.open, noted = notes().images;
      const next = o && ready(o.id) && lacksImages(o.story) ? o.id : fetching ? undefined : onDevice.find((m) => Object.hasOwn(noted, m.id) && ready(m.id))?.id;
      if (next === undefined) return;
      done.add(next);
      const story = o?.id === next ? o.story : await backend.getStory(next);
      if (story) await moveImagesOf(story, true);
    }
  }
  let moving: Promise<void> | null = null;
  let moveAgain = false;
  function moveImages(): Promise<void> {
    moveAgain = true;
    moving ??= (async () => {
      try { while (moveAgain) { moveAgain = false; await moveRound(); } } catch { /* the next sync goes on */ } finally { moving = null; }
    })();
    return moving;
  }
  /** For a copy, which could not find them later. */
  async function bringImages(story: Story): Promise<void> {
    const stored = new Set(await backend.mediaIds(story.id));
    await each([...collectMediaRefs(story)].filter((mid) => !stored.has(mid)), (mid) => fetchImage(story.id, mid), () => !remoteOn);
  }

  async function pushOne(story: Story): Promise<{ ok: boolean; status?: number }> {
    if (!remoteOn || !remote) return { ok: false };
    const startDelGen = deleteGen.get(story.id) ?? 0;
    try {
      // While this one waited, a later version may have been stored. That one has its own upload, and maybe another base.
      if ((await backend.rev(story.id)) !== story.updatedAt || (deleteGen.get(story.id) ?? 0) !== startDelGen) return { ok: false };
      const earlier = unanswered(story.id);
      if (earlier !== undefined) {
        // This one continues it if it did arrive.
        const now = await remote.listPlainStories();
        if (!now.ok) return { ok: false, status: now.status };
        if (now.stories.some((s) => s.id === story.id && s.updatedAt === earlier)) setBase(story.id, earlier);
      }
      mark('sent', story.id, story.updatedAt);
      const base = baseOf(story.id);
      // Null makes the server refuse if it has one after all.
      const r = await remote.putPlainStory(story.id, story, false, base === 0 ? null : base);
      if (!r.ok && r.status && unanswered(story.id) === story.updatedAt) mark('sent', story.id, null);
      if (r.ok) {
        if ((deleteGen.get(story.id) ?? 0) === startDelGen) {
          setBase(story.id, r.updatedAt);
          clearPendingIfMatches(story.id, story.updatedAt);
          clearConflicted(story.id);
          onServer?.set(story.id, metaOf(story));
          if (collectMediaRefs(story).size) mark('images', story.id, story.updatedAt);
          // Accepted: nobody has a version this one does not know.
          if (snap.open?.id === story.id && snap.open.newer && openRev === story.updatedAt) patchOpen((x) => ({ ...x, newer: false }));
        }
        return { ok: true };
      }
      return { ok: false, status: r.status };
    } catch {
      return { ok: false };
    }
  }

  /** Reads a story from the server. The stored one is not touched. */
  async function download(id: string, startClearGen: number): Promise<Story | null> {
    if (!remoteOn || !remote) return null;
    const startDelGen = deleteGen.get(id) ?? 0;
    const got = await remote.getPlainStory(id);
    if (!got.ok || clearGen !== startClearGen || (deleteGen.get(id) ?? 0) !== startDelGen || Object.hasOwn(pendingDeletes(), id)) return null;
    return hydrateStory(got.story);
  }

  const pulls = new Map<string, Promise<Story | null>>();
  /** `over` is the stored version it replaces. Changes made here meanwhile, in this tab or another, stop it. Its images come later. */
  function pullStoryFromServer(id: string, startClearGen: number, over: number | null): Promise<Story | null> {
    const pulling = pulls.get(id) ?? (async () => {
      const startEditGen = editGen;
      const theirs = await download(id, startClearGen);
      if (!theirs || (snap.open?.id === id && (working() || hasConflict(id) || editGen !== startEditGen))) return null;
      if (!(await backend.putStory(theirs, over))) return null;
      setBase(id, theirs.updatedAt);
      clearPendingForce(id);
      clearConflicted(id);
      mark('images', id, collectMediaRefs(theirs).size ? -theirs.updatedAt : null);
      await refreshEntry(theirs, relistSoon);
      return theirs;
    })().finally(() => { pulls.delete(id); });
    pulls.set(id, pulling);
    return pulling;
  }
  /** The stored story. One that is only on the server is brought here first. */
  async function readStory(id: string): Promise<Story | null> {
    const mine = await backend.getStory(id);
    if (mine || !remoteOn) return mine;
    // A sync may have stored it a moment earlier.
    return (await pullStoryFromServer(id, clearGen, null)) ?? backend.getStory(id);
  }
  async function findStory(id: string): Promise<VaultResult<Story>> {
    try {
      const story = await readStory(id);
      if (story) return ok(story);
      return err(onServer?.has(id) ? 'It is only on your server, and it could not be fetched. Try again in a moment.' : 'That story could not be found.', 'not-found');
    } catch { return err(UNREADABLE); }
  }

  /** Shows a stored version in place of the open one. Nothing may have changed here meanwhile. */
  async function show(at: number, story: Story, newer: boolean): Promise<void> {
    for (const mid of collectMediaRefs(story)) {
      if (urls.has(mid)) continue;
      const img = await backend.getMedia(story.id, mid);
      const u = img && makeUrl(img.bytes, img.type);
      if (u) urls.set(mid, u);
    }
    if (snap.open?.epoch !== at) return;
    if (working()) { patchOpen((x) => ({ ...x, newer: true })); return; }
    comesFrom(story);
    set({ open: { ...snap.open, story, newer } });
  }

  /** Another tab of this browser may have saved the open story, or deleted it. */
  async function followStored(): Promise<void> {
    const o = snap.open, rev = openRev;
    if (!o || saving || reloading) return;
    const now = await backend.rev(o.id);
    const moved = () => snap.open?.epoch !== o.epoch || openRev !== rev || !!saving || !!reloading;
    // A missing copy does not prove that the story was deleted: this may be the last one. The server's list tells.
    if (now === null || now === rev || moved()) return;
    const stored = working() ? null : await backend.getStory(o.id);
    if (moved()) return;
    // A page from before playthroughs existed saves a story without them.
    if (!stored || (snap.open!.story.playthrough && !stored.playthrough)) { patchOpen((x) => ({ ...x, newer: true })); return; }
    await show(o.epoch, stored, hasConflict(o.id));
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
      for (const [delId, delAt] of Object.entries(pendingDeletes())) {
        if (!remoteOn || clearGen !== myClearGen) return;
        const delRes = await remote.deletePlainStory(delId, delAt);
        // 409: it was played elsewhere after it was deleted here, so it stays, and the list below brings it back.
        if (delRes.ok || delRes.status === 404 || delRes.status === 409) {
          if (pendingDeletes()[delId] === delAt) clearPendingDelete(delId);
        }
      }

      if (!remoteOn || clearGen !== myClearGen) return;
      if (snap.unreachable) set({ unreachable: false });
      const wasDown = down, listed = await remote.listPlainStories();
      if (!remoteOn || clearGen !== myClearGen) return;
      down = !listed.ok;
      if (!listed.ok) { set({ unreachable: true }); return; }
      const remoteMap = new Map(listed.stories.map((m) => [m.id, m]));
      const deletedMap = new Map(listed.deleted.map((d) => [d.id, d.at]));
      // An upload whose answer was lost, and that did arrive.
      for (const m of listed.stories) if (unanswered(m.id) === m.updatedAt) setBase(m.id, m.updatedAt);
      // What the server has is in the library from now on. The stories themselves follow.
      if (wasDown) waits.clear();
      onServer = new Map(remoteMap);
      snap = { ...snap, listed: true };
      relist();
      await refreshList();
      if (!remoteOn || clearGen !== myClearGen || snap.problem) return;
      const local = onDevice;
      const localMap = new Map(local.map((m) => [m.id, m]));

      /** These lists can be old by the time their turn comes. */
      const same = async (lm: { id: string; updatedAt: number }) => (await backend.rev(lm.id)) === lm.updatedAt;
      const shown = snap.open;
      if (shown && !localMap.has(shown.id) && !remoteMap.has(shown.id) && deletedMap.has(shown.id) && !working()) {
        // Deleted in another tab.
        epoch++;
        revokeOpenUrls();
        set({ open: null });
      }

      // 1) Pull new or newer stories from server, the latest first
      fetching = true;
      for (const rm of [...listed.stories].sort(byDate)) {
        if (!remoteOn || clearGen !== myClearGen) return;
        if (Object.hasOwn(pendingDeletes(), rm.id) || !onServer?.has(rm.id)) continue;
        const lm = localMap.get(rm.id);
        // Opened meanwhile, so it is here already.
        if (!lm && onDevice.some((m) => m.id === rm.id)) continue;
        if (!lm || rm.updatedAt > lm.updatedAt) {
          const mine = lm ? unsent(lm) : hasPending(rm.id);
          if (mine || hasConflict(rm.id) || (snap.open?.id === rm.id && working())) {
            if (lm && mine) setConflicted(rm.id, lm.updatedAt);
            if (snap.open?.id === rm.id) patchOpen((x) => ({ ...x, newer: true }));
            continue;
          }
          const pulled = await pullStoryFromServer(rm.id, myClearGen, lm?.updatedAt ?? null);
          if (!remoteOn || clearGen !== myClearGen) return;
          if (pulled && snap.open?.id === rm.id) await show(snap.open.epoch, pulled, false);
          if (pulled) void moveImages();
        } else if (lm.updatedAt === rm.updatedAt && (baseOf(rm.id) !== rm.updatedAt || hasPending(rm.id) || hasConflict(rm.id) || (snap.open?.id === rm.id && snap.open.newer))) {
          // The same version: whatever was noted about an earlier one is settled.
          if (!(await same(lm))) continue;
          setBase(rm.id, rm.updatedAt);
          clearPendingForce(rm.id);
          clearConflicted(rm.id);
          if (snap.open?.id === rm.id && !working() && openRev === rm.updatedAt) patchOpen((x) => ({ ...x, newer: false }));
        }
      }
      fetching = false;

      // 2) Push local-only or newer local stories, respecting server tombstones
      for (const lm of local) {
        if (!remoteOn || clearGen !== myClearGen) return;
        const rm = remoteMap.get(lm.id);
        if (!rm) {
          const delAt = deletedMap.get(lm.id);
          if (delAt !== undefined && delAt >= lm.updatedAt) {
            if (!(await same(lm))) continue;
            // Respect server tombstone unless local has unacknowledged or conflicted edits (F01).
            if (hasConflict(lm.id) || unsent(lm) || (snap.open?.id === lm.id && working())) {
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
            dropEntry(lm.id);
            continue;
          }
          const st = await backend.getStory(lm.id);
          if (st && remoteOn && clearGen === myClearGen) await pushOne(st);
        } else if (lm.updatedAt > rm.updatedAt || hasPending(lm.id)) {
          // Refused before, and the server still has another version: sending it again would change nothing.
          let refused = hasConflict(lm.id) && baseOf(lm.id) !== rm.updatedAt;
          const st = refused ? null : await backend.getStory(lm.id);
          if (st && remoteOn && clearGen === myClearGen) {
            const pushed = await pushOne(st);
            refused = !pushed.ok && pushed.status === 409;
            if (refused) setConflicted(lm.id, lm.updatedAt);
          }
          if (refused && snap.open?.id === lm.id) patchOpen((x) => ({ ...x, newer: true }));
        }
      }
      if (clearGen === myClearGen) relist();
    } catch { /* offline: keep local copies */ } finally {
      fetching = false;
      void moveImages();
    }
  }

  let listing: Promise<void> | null = null;
  let listStale = false;
  const byDate = (a: { updatedAt: number }, b: { updatedAt: number }) => b.updatedAt - a.updatedAt;

  let relisting: ReturnType<typeof setTimeout> | null = null;
  /** For what arrives by itself. Drawing a large library for each story and cover would keep a phone busy longer than fetching them. */
  function relistSoon(): void {
    relisting ??= setTimeout(relist, Math.min(1000, 100 + 5 * snap.stories.length));
  }
  /** Shows the stories of this device and, once the server has named its own, the ones that are only there. */
  function relist(): void {
    if (relisting) { clearTimeout(relisting); relisting = null; }
    const n = notes(), stored = new Set(onDevice.map((m) => m.id)), deleted = pendingDeletes();
    const stories = onDevice.map((m): LocalStoryMeta => {
      const both = onServer ? onServer.has(m.id) : (n.base[m.id] ?? 0) > 0;
      const late = !!remote && (!both || Object.hasOwn(n.pending, m.id) || Object.hasOwn(n.conflicted, m.id) || m.updatedAt > (n.base[m.id] ?? Infinity) || (n.images[m.id] ?? 0) > 0);
      return { ...m, stored: both ? 'both' : 'device', ...(late ? { unsent: true } : (onServer?.get(m.id)?.updatedAt ?? 0) > m.updatedAt ? { behind: true } : {}) };
    });
    for (const { id, title, createdAt, updatedAt, turns, cover } of onServer?.values() ?? []) {
      if (!stored.has(id) && !Object.hasOwn(deleted, id)) stories.push({ id, title, createdAt, updatedAt, turns, ...(cover ? { cover } : {}), stored: 'server' });
    }
    set({ stories: stories.sort(byDate) });
  }

  function setCover(key: string, img: { type: string; bytes: Uint8Array }): void {
    const u = makeUrl(img.bytes, img.type), old = coverUrls.get(key);
    if (!u) return;
    if (old) { try { URL.revokeObjectURL(old); } catch { /* ignore */ } }
    coverUrls.set(key, u);
  }
  async function loadCover({ id, cover }: LocalStoryMeta): Promise<void> {
    if (!cover || coverUrls.has(`${id}/${cover}`)) return;
    const gen = clearGen, img = await backend.getMedia(id, cover);
    if (img && clearGen === gen) setCover(`${id}/${cover}`, img);
  }
  function dropOldCovers(): void {
    const live = new Set(onDevice.map((m) => `${m.id}/${m.cover}`));
    for (const [k, u] of [...coverUrls]) {
      if (live.has(k)) continue;
      try { URL.revokeObjectURL(u); } catch { /* ignore */ }
      coverUrls.delete(k);
    }
  }

  /** A save changes one entry. Reading the list again would load every story in the library. */
  async function refreshEntry(story: Story, show = relist) {
    if (listing) listStale = true;
    const entry = metaOf(story), old = onDevice.find((m) => m.id === story.id);
    onDevice = [entry, ...onDevice.filter((m) => m !== old)].sort(byDate);
    if (old?.cover !== entry.cover) { dropOldCovers(); await loadCover(entry); }
    show();
  }
  function dropEntry(id: string): void {
    if (listing) listStale = true;
    onDevice = onDevice.filter((m) => m.id !== id);
    dropOldCovers();
    relist();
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
    let found: LocalStoryMeta[];
    // What was shown stays: an empty library would look as if everything was gone.
    try { found = await backend.list(); } catch { if (clearGen === startClearGen) set({ problem: UNREADABLE }); return; }
    for (const m of found) {
      if (clearGen !== startClearGen) return;
      await loadCover(m);
    }
    if (listStale || clearGen !== startClearGen) return;
    onDevice = found;
    dropOldCovers();
    snap = { ...snap, ready: true, problem: undefined };
    relist();
  }

  /** One story at a time, so a large library can be used meanwhile. */
  async function recountOld() {
    const old = onDevice.filter((m) => m.tokens === undefined);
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
      // Another tab may already have uploaded a version that continues this one.
      if (!pushed.ok && pushed.status === 409 && !((baseOf(toSave.id) ?? 0) > toSave.updatedAt)) {
        setConflicted(toSave.id, toSave.updatedAt);
        // Also when it was closed and opened again meanwhile.
        if (snap.open?.id === toSave.id) patchOpen((x) => ({ ...x, newer: true, ...(epoch === at ? { save: { state: 'saved', savedAt: Date.now() } } : {}) }));
      }
      relist();
      if (pushed.ok) void moveImages();
    }).catch(() => undefined);
  }

  async function save(): Promise<VaultResult> {
    if (reloading) { await reloading; return save(); }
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
        if (!(await backend.putStory(toSave, openRev))) {
          outcome = err(OTHER_TAB);
          if (epoch === at && snap.open) {
            dirty = true;
            patchOpen((x) => ({ ...x, newer: true, save: { state: 'failed', message: OTHER_TAB } }));
          }
          return;
        }
        const touched = openFrom?.id === toSave.id ? differingParts(openFrom, toSave) : 0;
        if (epoch === at) comesFrom(toSave);
        // Record durable delivery obligation before clearing dirty so a failed upload (e.g. 503) never loses local edits (F01).
        // Offline too: otherwise the next sync would replace them with a newer version without asking.
        if (remote) {
          setPending(toSave.id, toSave.updatedAt);
          if (touched) mark('parts', toSave.id, (notes().parts[toSave.id] ?? 0) | touched);
        }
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

  async function reload(): Promise<VaultResult<string | undefined>> {
    const o = snap.open;
    if (!o) return err('No local story is open.', 'not-found');
    const id = o.id, gen = clearGen;
    if (timer) { clearTimeout(timer); timer = null; }
    if (saving) await saving;
    // A reply that was just stopped needs a moment to let go of the story.
    for (let i = 0; held() && i < 40; i++) await new Promise((resolve) => setTimeout(resolve, 50));
    const said: string[] = [];
    /** `into` with the turns only `other` has, and the parts of `other` that this does not keep. */
    const keep = async (into: Story, other: Story): Promise<[story: Story, lost: number]> => {
      let both: Story | null;
      try { both = await keepUnsynced(into, other); } catch {
        // No room for another playthrough.
        await bringImages(other);
        const now = Date.now(), title = `${other.title.slice(0, 180)} (unsynced turns)`;
        const made = await c.create({ ...structuredClone(other), id: newId('s'), title, createdAt: now }, await backend.listMedia(id), false);
        if (!made.ok) throw new Error(made.message);
        said.push(`What you played only here was kept as a separate story, “${title}”.`);
        return [into, 0];
      }
      if (!both) return [into, ALL_PARTS];
      const added = both.playthroughs!.filter((p) => !into.playthroughs?.some((t) => t.id === p.id));
      said.push(`What you played only here was kept in Playthroughs: ${added.map((p) => `“${p.name}”`).join(', ')}.`);
      // The run that was open there keeps its characters, sheets and settings. Its date tells which one it is.
      return [both, added.some((p) => p.updatedAt === other.updatedAt) ? SHARED_PARTS : ALL_PARTS];
    };
    const here = () => snap.open?.epoch === o.epoch && clearGen === gen;
    // Deleted in another tab, but wanted here.
    clearPendingDelete(id);
    let story: Story | null;
    try {
      const theirs = await download(id, gen);
      const listed = !theirs && remoteOn && remote ? await remote.listPlainStories() : null;
      const stored = await backend.getStory(id);
      if (!here()) return err('The local story is no longer open.', 'locked');
      const mine = snap.open!.story, edits = editGen;
      const tab = stored && stored.updatedAt !== openRev ? stored : null;
      // What another tab saved is the newest when the server has nothing it did not start from.
      const newest = tab && (!theirs || baseOf(id) === theirs.updatedAt) ? tab : theirs;
      let changed = false;
      if (newest) {
        const touched = (notes().parts[id] ?? 0) | (openFrom ? differingParts(openFrom, mine) : 0);
        let into = newest, replaced = 0;
        for (const other of tab && tab !== newest ? [tab, mine] : [mine]) {
          const [next, lost] = await keep(into, other);
          into = next;
          replaced |= touched & lost & differingParts(other, newest);
        }
        if (replaced) said.push(`Your changes to ${partNames(replaced)} here were replaced by the newer version.`);
        changed = into !== newest;
        story = changed ? { ...into, updatedAt: after(newest.updatedAt) } : into;
      } else if (dirty || hasConflict(id) || hasPending(id)) {
        if (!listed?.ok || listed.stories.some((s) => s.id === id)) throw new Error(AGAIN);
        story = { ...mine, updatedAt: after(Math.max(mine.updatedAt, listed.deleted.find((d) => d.id === id)?.at ?? 0)) };
        changed = true;
        said.push('This story was deleted in another tab or device. The version you have here was kept.');
      } else {
        story = stored;
      }
      // An edit made meanwhile is not in this version. It stays, and so does the notice.
      const still = () => here() && editGen === edits && !held();
      if (!still()) throw new Error(AGAIN);
      if (story && story !== stored && !(await backend.putStory(story, stored?.updatedAt ?? null))) throw new Error(AGAIN);
      if (theirs) setBase(id, theirs.updatedAt);
      clearConflicted(id);
      if (newest && newest === theirs) clearPendingForce(id);
      if (story && changed) setPending(id, story.updatedAt);
      if (theirs && collectMediaRefs(theirs).size) mark('images', id, -theirs.updatedAt);
      if (!still()) throw new Error(AGAIN);
    } catch (e) {
      if (dirty && here()) schedule();
      return err(e instanceof Error ? e.message : AGAIN);
    }
    const blobs = story ? await backend.listMedia(id) : [];
    if (!here()) return err('The local story is no longer open.', 'locked');
    epoch++;
    dirty = false;
    revokeOpenUrls();
    if (!story) {
      set({ open: null });
      await refreshList();
      return err('That story is no longer on the server.', 'not-found');
    }
    for (const b of blobs) {
      const u = makeUrl(b.bytes, b.type);
      if (u) urls.set(b.id, u);
    }
    comesFrom(story);
    set({ open: { id, epoch, story, save: { state: 'saved', savedAt: Date.now() }, newer: false, conflicts: [] } });
    await refreshList();
    if (hasPending(id)) enqueueBackgroundPush(story, epoch);
    void moveImages();
    return ok([...new Set(said)].join(' ') || undefined);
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
      if (!next) onServer = null;
      waits.clear();
      snap = { ...snap, remote: next, listed: false, unreachable: false };
      relist();
      if (next) void c.sync();
    },
    holdWhile(working) { held = working; },
    async sync() {
      await followStored().catch(() => undefined);
      if (!remoteOn || !remote) return;
      syncing ??= runSync().finally(() => { syncing = null; });
      return syncing;
    },
    refresh: refreshList,

    async confirmSynced(id) {
      if (snap.open?.id === id) {
        const flushed = await c.flush();
        if (!flushed.ok) return flushed;
      } else if ((await backend.rev(id)) === null) await readStory(id);
      const check = async (): Promise<VaultResult<number>> => {
        const listed = remoteOn && remote ? await remote.listPlainStories() : null;
        const mine = await backend.rev(id);
        if (mine === null) return err('That story could not be found.', 'not-found');
        if (!remoteOn && !baseOf(id)) return ok(mine);
        if (!listed?.ok) return err('Your server cannot be reached, so newer turns from another device could be missed.');
        if (listed.stories.find((s) => s.id === id)?.updatedAt !== mine || hasConflict(id)) return err('This device and your server have different versions of it.');
        return ok(mine);
      };
      await uploadChain;
      const first = await check();
      if (first.ok || !remoteOn) return first;
      // A sync already under way may have started before the last change.
      await c.sync();
      await c.sync();
      return check();
    },

    async create(story, media = [], openNow = true) {
      if (openNow && snap.open) {
        const r = await c.close();
        if (!r.ok) return r;
      }
      try {
        const listed = remoteOn && remote ? await remote.listPlainStories() : null;
        const there = listed?.ok ? listed : null;
        // A story without its password keeps its id, so the one from an earlier time may be here, played since. This one goes next to it.
        const twin = await backend.getStory(story.id);
        if (twin && JSON.stringify({ ...twin, updatedAt: 0 }) === JSON.stringify({ ...hydrateStory(structuredClone(story)), updatedAt: 0 })) {
          // The original may be deleted next, so the copy needs all of its images here.
          const have = new Set(await backend.mediaIds(story.id)), lacking = media.filter((m) => !have.has(m.id));
          for (const m of lacking) await backend.putMedia(story.id, m.id, m.type, m.bytes);
          if (lacking.length && remote) {
            mark('images', story.id, twin.updatedAt);
            relist();
            void moveImages();
          }
          return openNow ? c.open(story.id).then((r) => (r.ok ? ok(story.id) : r)) : ok(story.id);
        }
        const taken = (await backend.rev(story.id)) !== null || Object.hasOwn(pendingDeletes(), story.id) || !!there?.stories.some((s) => s.id === story.id);
        const id = taken ? newId('s') : story.id;
        // Re-key any legacy non-32-hex media IDs (e.g. 64-hex SHA-256 from v1 vaults or legacy saves) to fresh 32-hex IDs.
        const remap = new Map<string, string>();
        const cleanMedia = media.map((m) => {
          if (MEDIA_ID_RE.test(m.id)) return m;
          const nextId = remap.get(m.id) ?? randomHex32();
          remap.set(m.id, nextId);
          return { ...m, id: nextId };
        });
        const remappedStory = remap.size ? remapStoryMediaIds(story, remap) : story;
        const clean: Story = { ...remappedStory, id, updatedAt: after(there?.deleted.find((d) => d.id === id)?.at ?? 0) };
        try {
          for (const m of cleanMedia) await backend.putMedia(id, m.id, m.type, m.bytes);
          if (!(await backend.putStory(clean, null))) return err(OTHER_TAB);
        } catch (e) {
          // Without a story, nothing would ever show or delete these images.
          if ((await backend.rev(id).catch(() => 0)) === null) await backend.deleteMedia(id).catch(() => undefined);
          throw e;
        }
        if (remote) {
          mark('base', clean.id, 0);
          setPending(clean.id, clean.updatedAt);
        }
        if (there) {
          const pushed = await pushOne(clean);
          if (pushed.ok) await moveImagesOf(clean).catch(() => undefined);
          else if (pushed.status === 409) setConflicted(clean.id, clean.updatedAt);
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
      const found = await findStory(id);
      if (seq !== openSeq) return ok(undefined);
      if (!found.ok) return found;
      const story = found.value;
      const blobs = await backend.listMedia(id);
      if (seq !== openSeq) return ok(undefined);
      revokeOpenUrls();
      for (const b of blobs) {
        const u = makeUrl(b.bytes, b.type);
        if (u) urls.set(b.id, u);
      }
      epoch++;
      dirty = false;
      comesFrom(story);
      set({ open: { id, epoch, story, save: { state: 'saved', savedAt: Date.now() }, newer: hasConflict(id), conflicts: [] } });
      // A newer version may have been stored while this one was being read.
      await followStored().catch(() => undefined);
      const shown = snap.open as OpenStory | null;
      if (remoteOn && shown?.id === id && lacksImages(shown.story)) {
        // It can be read already. Its images appear as they come.
        const coming: Promise<void> = moveImagesOf(shown.story).catch(() => undefined).finally(() => { if (wanted === coming) wanted = null; });
        wanted = coming;
      }
      return ok(undefined);
    },

    reloadOpen() {
      return (reloading ??= reload().finally(() => { reloading = null; }));
    },

    update(at, story) {
      if (!snap.open || snap.open.epoch !== at) return err('The local story is no longer open.', 'locked');
      editGen++;
      dirty = true;
      const updatedAt = after(snap.open.story.updatedAt, story.updatedAt);
      set({ open: { ...snap.open, story: updatedAt === story.updatedAt ? story : { ...story, updatedAt }, save: { state: 'unsaved' } } });
      schedule();
      return ok(undefined);
    },

    async flush() {
      if (timer) { clearTimeout(timer); timer = null; }
      return save();
    },

    async close() {
      if (!snap.open) return ok(undefined);
      let said: string | undefined;
      // Loop flush until no new dirty edits arrived while writing, then bump epoch so concurrent updates are rejected cleanly.
      while (dirty || saving) {
        const r = await c.flush();
        if (r.ok) continue;
        if (!snap.open?.newer) return r;
        // Another tab saved first: what was played here goes into that version.
        const merged = await c.reloadOpen();
        if (!merged.ok) return merged;
        said = merged.value;
      }
      epoch++;
      dirty = false;
      revokeOpenUrls();
      set({ open: null });
      return ok(said);
    },

    discard() {
      if (timer) { clearTimeout(timer); timer = null; }
      epoch++;
      dirty = false;
      revokeOpenUrls();
      set({ open: null });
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
      if (remoteOn) void sendImage(o.id, id, { type: kind.type, bytes });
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
      const found = snap.open?.id === id ? ok(snap.open.story) : await findStory(id);
      if (!found.ok) return found;
      const src = found.value;
      await bringImages(src);
      const media = await backend.listMedia(id), have = new Set(media.map((m) => m.id));
      if ((notes().images[id] ?? 0) < 0 && [...collectMediaRefs(src)].some((mid) => !have.has(mid))) {
        return err('Some of its images have not arrived on this device yet. Try again in a moment.');
      }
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
        // An export or a separate copy is the way out when this story cannot be saved.
        if (!flushed.ok && !partial) return flushed;
      }
      const found = snap.open?.id === id ? ok(snap.open.story) : await findStory(id);
      if (!found.ok) return found;
      const story = found.value;
      // Hydrate any missing referenced images from the server and verify every image is present before allowing destructive migration.
      const refs = [...collectMediaRefs(story)];
      await bringImages(story);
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
      // Images travel as text, a third larger. Added up first: building the file could already be too much for a phone.
      if (media.reduce((n, m) => n + m.bytes.length, 0) * 4 / 3 > MAX_SAVE_BYTES) return err(EXPORT_TOO_LARGE, 'too-large');
      const exportedMedia: MediaExport[] = media.map((m) => ({ id: m.id, type: m.type, data: toBase64(m.bytes) }));
      const doc = { format: SAVE_FORMAT, version: SAVE_VERSION, exportedAt: Date.now(), stories: [detachPolicy(story)], media: exportedMedia };
      const slug = story.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'story';
      const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
      return blob.size > MAX_SAVE_BYTES ? err(EXPORT_TOO_LARGE, 'too-large') : ok({ name: `${slug}.sillynexus.json`, blob });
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
      const had = (await backend.rev(id).catch(() => null)) ?? onServer?.get(id)?.updatedAt ?? 0;
      // A sync under way must not bring it back.
      onServer?.delete(id);
      await backend.deleteStory(id);
      forgetMeta(id);
      if (remoteOn && remote) {
        const res = await remote.deletePlainStory(id).catch(() => ({ ok: false as const, status: 0, message: 'offline' }));
        if (res.ok || res.status === 404) clearPendingDelete(id);
        else markPendingDelete(id, had);
      } else {
        // Always record pending delete when offline/signed-out so a previously synced story cannot resurrect on reconnect.
        markPendingDelete(id, had);
      }
      dropEntry(id);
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
      syncMeta = parseMeta(null);
      writeNotes(storage, PLAIN_SYNC_META_KEY, syncMeta, true);
      deletions = {};
      writeNotes(storage, PENDING_DELETES_KEY, deletions, true);
      revokeOpenUrls();
      for (const u of coverUrls.values()) { try { URL.revokeObjectURL(u); } catch { /* ignore */ } }
      coverUrls.clear();
      await backend.clear();
      onDevice = [];
      set({ open: null });
      // What the server has stays there, and can be opened again.
      relist();
    },
  };
  return c;
}
