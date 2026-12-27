/**
 * Encrypted Global Character Library: reusable Characters & Player Personas with named foreground sprites,
 * backgrounds, portraits/illustrations, and standalone package import/export.
 *
 * Security model:
 * - Stored strictly encrypted as a v2 vault envelope (`id: "character-library"`) + per-image encrypted SNM1 blobs
 *   in its own dedicated IndexedDB (`sillynexus-characters`, separate from story vaults) and synced as opaque
 *   ciphertext to `/api/character-library`.
 * - Its 256-bit encryption secret lives inside the user's encrypted Master Vault (`presets.characterLibrary`),
 *   so unlocking the Master Vault unlocks both your stories and your entire Character Library in one step,
 *   and locking wipes every key, profile and object URL from RAM immediately.
 */
import type { Background, Character, CharacterContext, Foreground, SheetOptions, Story, TextSheet } from './types.ts';
import type { MediaExport, StorageLike } from './storage.ts';
import * as api from '../api.ts';
import {
  createVault,
  newMediaId,
  openMediaBlob,
  openVaultWithKey,
  sealMediaBlob,
  unlockVault,
  updateVault,
  type MediaIndex,
} from './vaultCrypto.ts';
import {
  MEDIA_ID_RE,
  parseEnvelope,
  serializeEnvelope,
  type VaultEnvelopeV2,
  type VaultMediaItem,
} from './vaultEnvelope.ts';
import { fromBase64, MAX_MEDIA_BYTES, sniffImage, toBase64 } from './media.ts';
import { optimizeImage, optimizeUploadsEnabled } from './imageOptimize.ts';
import { newCharacter } from './factory.ts';
import { newId } from './ids.ts';
import { openZip } from './zipReader.ts';
import { pathProblem } from './storyPackage.ts';
import { MAX_IMPORT_BYTES, parseCharacterOptions } from './storage.ts';
import { MAX_MEDIA_COUNT_V2 } from './vaultEnvelope.ts';
import { generateStorySecret, masterVault, type MasterVaultController } from './masterVault.ts';

export const CHAR_LIBRARY_ID = 'character-library';
export const CHAR_LIBRARY_TITLE = 'Character library';
export const CHAR_LIBRARY_META_KEY = 'sillynexus.charLibraryMeta.v1';
export const CHAR_PACKAGE_FORMAT = 'sillynexus.character';
const CHAR_DB_NAME = 'sillynexus-characters';

export interface CharacterMediaSlot {
  label: string;
  media: string;
}

export interface LibraryCharacter {
  id: string;
  name: string;
  summary: string;
  role: string;
  appearance: string;
  personality: string;
  notes: string;
  /** Rich freeform AI-facing description (supports {{user}} placeholder). */
  description: string;
  /** Optional free-text character sheet (IMP-7). Copied into a story as waiting (or active if protagonist). */
  sheet?: string;
  context?: CharacterContext;
  sheetOptions?: SheetOptions;
  language: string;
  isPersona: boolean;
  hue: number;
  cover?: string;
  foregrounds: CharacterMediaSlot[];
  backgrounds: CharacterMediaSlot[];
  illustrations: CharacterMediaSlot[];
  createdAt: number;
  updatedAt: number;
}

export interface CharacterLibrarySnapshot {
  unlocked: boolean;
  /** 'encrypted' when backed by Master Vault, 'local' when used unencrypted in this browser, 'locked' otherwise. */
  mode: 'locked' | 'encrypted' | 'local';
  busy: boolean;
  characters: LibraryCharacter[];
  updatedAt: number | null;
  error: string | null;
}

export interface PlainCharRecord {
  characters: LibraryCharacter[];
  mediaIndex: Array<{ id: string; type: string }>;
  updatedAt: number;
}

export interface CharLocalStore {
  getEnvelope(): Promise<{ envelope: string; updatedAt: number } | null>;
  putEnvelope(envelope: string, updatedAt: number): Promise<void>;
  getBlob(id: string): Promise<Uint8Array | null>;
  putBlob(id: string, bytes: Uint8Array): Promise<void>;
  deleteBlob(id: string): Promise<void>;
  getPlain?(): Promise<PlainCharRecord | null>;
  putPlain?(rec: PlainCharRecord): Promise<void>;
  clearPlain?(): Promise<void>;
  clear(): Promise<void>;
}

export function createMemoryCharStore(): CharLocalStore {
  let env: { envelope: string; updatedAt: number } | null = null;
  let plain: PlainCharRecord | null = null;
  const blobs = new Map<string, Uint8Array>();
  return {
    async getEnvelope() { return env; },
    async putEnvelope(envelope, updatedAt) { env = { envelope, updatedAt }; },
    async getBlob(id) { return blobs.get(id) ?? null; },
    async putBlob(id, bytes) { blobs.set(id, new Uint8Array(bytes)); },
    async deleteBlob(id) { blobs.delete(id); },
    async getPlain() { return plain ? structuredClone(plain) : null; },
    async putPlain(rec) { plain = structuredClone(rec); },
    async clearPlain() {
      plain = null;
      for (const k of [...blobs.keys()]) if (k.startsWith('plain/')) blobs.delete(k);
    },
    async clear() { env = null; plain = null; blobs.clear(); },
  };
}

function createIdbCharStore(): CharLocalStore {
  const openDb = () => new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(CHAR_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('blobs')) db.createObjectStore('blobs', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB failed'));
  });
  const withDb = async <T>(fn: (db: IDBDatabase) => Promise<T>): Promise<T> => {
    const db = await openDb();
    try { return await fn(db); } finally { db.close(); }
  };
  const reqP = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
  const txDone = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB tx failed'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB tx aborted'));
  });
  return {
    getEnvelope: () => withDb(async (db) => {
      const r = await reqP(db.transaction('meta', 'readonly').objectStore('meta').get('current')) as { envelope?: string; updatedAt?: number } | undefined;
      return r && typeof r.envelope === 'string' && typeof r.updatedAt === 'number' ? { envelope: r.envelope, updatedAt: r.updatedAt } : null;
    }).catch(() => null),
    putEnvelope: (envelope, updatedAt) => withDb(async (db) => {
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put({ id: 'current', envelope, updatedAt });
      await txDone(tx);
    }),
    getBlob: (id) => withDb(async (db) => {
      const r = await reqP(db.transaction('blobs', 'readonly').objectStore('blobs').get(id)) as { bytes?: Uint8Array } | undefined;
      return r?.bytes instanceof Uint8Array ? r.bytes : null;
    }).catch(() => null),
    putBlob: (id, bytes) => withDb(async (db) => {
      const tx = db.transaction('blobs', 'readwrite');
      tx.objectStore('blobs').put({ id, bytes: new Uint8Array(bytes) });
      await txDone(tx);
    }),
    deleteBlob: (id) => withDb(async (db) => {
      const tx = db.transaction('blobs', 'readwrite');
      tx.objectStore('blobs').delete(id);
      await txDone(tx);
    }).catch(() => undefined),
    getPlain: () => withDb(async (db) => {
      const r = await reqP(db.transaction('meta', 'readonly').objectStore('meta').get('plain-local')) as { record?: PlainCharRecord } | undefined;
      return r?.record ?? null;
    }).catch(() => null),
    putPlain: (record) => withDb(async (db) => {
      const tx = db.transaction('meta', 'readwrite');
      tx.objectStore('meta').put({ id: 'plain-local', record });
      await txDone(tx);
    }),
    clearPlain: () => withDb(async (db) => {
      const tx = db.transaction(['meta', 'blobs'], 'readwrite');
      tx.objectStore('meta').delete('plain-local');
      const cur = tx.objectStore('blobs').openCursor();
      await new Promise<void>((resolve, reject) => {
        cur.onsuccess = () => {
          const c = cur.result;
          if (c) {
            if (typeof c.key === 'string' && c.key.startsWith('plain/')) c.delete();
            c.continue();
          } else resolve();
        };
        cur.onerror = () => reject(cur.error ?? new Error('Cursor failed'));
      });
      await txDone(tx);
    }).catch(() => undefined),
    clear: () => withDb(async (db) => {
      const tx = db.transaction(['meta', 'blobs'], 'readwrite');
      tx.objectStore('meta').clear();
      tx.objectStore('blobs').clear();
      await txDone(tx);
    }).catch(() => undefined),
  };
}

export interface CharLibraryRemote {
  getEnvelope(): Promise<{ status: number; json: Record<string, unknown> }>;
  putEnvelope(envelope: string, base: number | null): Promise<{ status: number; json: Record<string, unknown> }>;
  missingMedia(ids: string[]): Promise<{ ok: boolean; missing: string[] }>;
  putMedia(mediaId: string, bytes: Uint8Array): Promise<boolean>;
  getMedia(mediaId: string): Promise<Uint8Array | null>;
}

function defaultRemote(): CharLibraryRemote {
  const req = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer', ...init });
    const json: Record<string, unknown> = res.ok || res.status === 412 || res.status === 409 ? (await res.json().catch(() => ({})) as Record<string, unknown>) : {};
    return { status: res.status, json };
  };
  return {
    getEnvelope: () => req('/api/character-library'),
    putEnvelope: (envelope, base) => req('/api/character-library', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ envelope, base }) }),
    missingMedia: async (ids) => {
      const r = await req('/api/character-library/media/missing', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) });
      return { ok: r.status === 200 && Array.isArray(r.json.missing), missing: Array.isArray(r.json.missing) ? r.json.missing.filter((x): x is string => typeof x === 'string') : [] };
    },
    putMedia: async (mediaId, bytes) => {
      const res = await fetch(`/api/character-library/media/${encodeURIComponent(mediaId)}`, {
        method: 'PUT', credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes),
      });
      return res.ok;
    },
    getMedia: async (mediaId) => {
      const res = await fetch(`/api/character-library/media/${encodeURIComponent(mediaId)}`, {
        credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer',
      });
      return res.ok ? new Uint8Array(await res.arrayBuffer()) : null;
    },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.slice(0, max) : '');

function parseSlots(raw: unknown, max = 60): CharacterMediaSlot[] {
  if (!Array.isArray(raw)) return [];
  const out: CharacterMediaSlot[] = [];
  for (const x of raw.slice(0, max)) {
    if (!isObj(x) || typeof x.label !== 'string' || typeof x.media !== 'string') continue;
    const label = x.label.trim().slice(0, 80);
    if (label && MEDIA_ID_RE.test(x.media)) out.push({ label, media: x.media });
  }
  return out;
}

function parseCharacters(text: string): LibraryCharacter[] {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return []; }
  const arr = isObj(raw) && Array.isArray(raw.characters) ? raw.characters : [];
  const out: LibraryCharacter[] = [];
  const seen = new Set<string>();
  for (const item of arr.slice(0, 200)) {
    if (!isObj(item) || typeof item.name !== 'string' || !item.name.trim()) continue;
    const id = typeof item.id === 'string' && /^ch_[\w-]{1,61}$/.test(item.id) && !seen.has(item.id) ? item.id : newId('ch');
    seen.add(id);
    const hue = typeof item.hue === 'number' && Number.isFinite(item.hue) ? ((Math.round(item.hue) % 360) + 360) % 360 : 250;
    const cover = typeof item.cover === 'string' && MEDIA_ID_RE.test(item.cover) ? item.cover : undefined;
    out.push({
      id,
      name: item.name.trim().slice(0, 120),
      summary: str(item.summary, 280),
      role: str(item.role, 200),
      appearance: str(item.appearance, 2000),
      personality: str(item.personality, 2000),
      notes: str(item.notes, 4000),
      description: str(item.description, 8000),
      ...parseCharacterOptions(item),
      ...(typeof item.sheet === 'string' && item.sheet.trim() ? { sheet: item.sheet } : {}),
      language: str(item.language, 40) || 'English',
      isPersona: item.isPersona === true,
      hue,
      ...(cover ? { cover } : {}),
      foregrounds: parseSlots(item.foregrounds, 80),
      backgrounds: parseSlots(item.backgrounds, 40),
      illustrations: parseSlots(item.illustrations, 40),
      createdAt: typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : Date.now(),
      updatedAt: typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt) ? item.updatedAt : Date.now(),
    });
  }
  return out;
}

function collectCharMediaIds(chars: readonly LibraryCharacter[]): Set<string> {
  const ids = new Set<string>();
  for (const c of chars) {
    if (c.cover) ids.add(c.cover);
    for (const s of c.foregrounds) ids.add(s.media);
    for (const s of c.backgrounds) ids.add(s.media);
    for (const s of c.illustrations) ids.add(s.media);
  }
  return ids;
}

export function reusableSheet(sh: TextSheet) {
  const { aliases, aiUpdates, send, status, context } = sh;
  return { sheet: sh.text, sheetOptions: structuredClone({ aliases, aiUpdates, send, status, context }) };
}

export function libraryBlurb(c: Pick<Character, 'context' | 'role'>): string {
  const role = c.context?.rules?.role;
  return c.context?.summary?.trim().slice(0, 280) || (!role || role.mode === 'always' ? c.role.slice(0, 200) : '');
}

export function newLibraryCharacter(partial: Partial<LibraryCharacter> = {}): LibraryCharacter {
  const now = Date.now();
  return {
    id: newId('ch'),
    name: '',
    summary: '',
    role: '',
    appearance: '',
    personality: '',
    notes: '',
    description: '',
    language: 'English',
    isPersona: false,
    hue: Math.floor(Math.random() * 360),
    foregrounds: [],
    backgrounds: [],
    illustrations: [],
    createdAt: now,
    updatedAt: now,
    ...partial,
  };
}

/** Converts a reusable LibraryCharacter into a Story Cast member + backgrounds + foregrounds ready to attach. */
export function buildStoryLinkFromCharacter(
  char: LibraryCharacter,
  asPlayer: boolean,
  readBytes: (mediaId: string) => { type: string; bytes: Uint8Array } | null,
): {
  cast: Character;
  foregrounds: Foreground[];
  backgrounds: Background[];
  media: VaultMediaItem[];
} {
  const media: VaultMediaItem[] = [];
  const added = new Set<string>();
  const take = (mediaId: string | undefined): string | undefined => {
    if (!mediaId) return undefined;
    const raw = readBytes(mediaId);
    if (!raw) return undefined;
    if (!added.has(mediaId)) {
      added.add(mediaId);
      media.push({ id: mediaId, type: raw.type, bytes: raw.bytes });
    }
    return mediaId;
  };
  const portraitId = take(char.cover ?? char.illustrations[0]?.media ?? char.foregrounds[0]?.media);
  const combinedNotes = [char.description.trim(), char.notes.trim()].filter(Boolean).join('\n\n');
  const cast = newCharacter({
    name: char.name.trim() || 'Unnamed',
    role: char.role.trim(),
    appearance: char.appearance.trim(),
    personality: char.personality.trim(),
    notes: combinedNotes,
    ...(char.context ? { context: structuredClone(char.context) } : {}),
    isPlayer: asPlayer,
    present: true,
    hue: char.hue,
    ...(portraitId ? { portrait: portraitId } : {}),
  });
  const foregrounds: Foreground[] = [];
  for (const fg of char.foregrounds) {
    const mid = take(fg.media);
    if (mid) foregrounds.push({ label: fg.label, media: mid, ...(asPlayer ? {} : { character: cast.name }) });
  }
  const backgrounds: Background[] = [];
  for (const bg of char.backgrounds) {
    const mid = take(bg.media);
    if (mid) backgrounds.push({ label: bg.label, media: mid });
  }
  return { cast, foregrounds, backgrounds, media };
}

export interface CharacterLibraryController {
  subscribe(listener: () => void): () => void;
  getSnapshot(): CharacterLibrarySnapshot;
  /** Unlocks or initializes the encrypted Character Library using the unlocked Master Vault (or opens saved local mode if Master Vault is unconfigured). */
  ensureUnlocked(remoteOn?: boolean): Promise<boolean>;
  /** Opt-in passwordless local mode (this browser only, unencrypted) when Master Vault is not used. */
  enableLocalMode(): Promise<boolean>;
  lock(): void;
  upsert(char: LibraryCharacter): Promise<void>;
  remove(id: string): Promise<void>;
  /** Encrypts and adds an image (or optimized upload) to the unlocked Character Library, returning its media id. */
  putImage(file: Blob): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  /** Stores already-validated raw image bytes into the unlocked Character Library. */
  putRawImage(bytes: Uint8Array): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  mediaUrl(id: string | undefined): string | null;
  getImageBytes(id: string): { type: string; bytes: Uint8Array } | null;
  /** Batch-imports cast members + their covers and linked foreground sprites from a Story or imported story package. */
  importCastFromStory(
    story: Story,
    resolveMedia: (mediaId: string) => Promise<{ type: string; bytes: Uint8Array } | null>,
    onlyIds?: readonly string[],
  ): Promise<{ imported: number; updated: number }>;
  /** Exports one character + all its images as a standalone JSON character package. */
  exportPackage(id: string): { name: string; blob: Blob } | null;
  /** Imports a standalone `.json` or `.zip` character package (with images) into the Character Library. */
  importPackage(file: File): Promise<{ ok: true; character: LibraryCharacter } | { ok: false; message: string }>;
  sync(): Promise<void>;
  clearLocal(): Promise<void>;
}

export function createCharacterLibrary(opts: {
  vault?: MasterVaultController;
  localStore?: CharLocalStore;
  remote?: CharLibraryRemote;
  storage?: StorageLike;
  now?: () => number;
} = {}): CharacterLibraryController {
  const mv = opts.vault ?? masterVault;
  const localStore = opts.localStore ?? createIdbCharStore();
  const remote = opts.remote ?? defaultRemote();
  const now = opts.now ?? (() => Date.now());
  const getStorage = (): StorageLike | null => {
    if (opts.storage) return opts.storage;
    try { return globalThis.localStorage ?? null; } catch { return null; }
  };

  const listeners = new Set<() => void>();
  let sessionKey: CryptoKey | null = null;
  let sessionEnv: VaultEnvelopeV2 | null = null;
  let sessionIndex: MediaIndex = new Map();
  let localPlainMode = false;
  let plainUpdatedAt: number | null = null;
  let characters: LibraryCharacter[] = [];
  const plainMedia = new Map<string, { type: string; bytes: Uint8Array }>();
  const objectUrls = new Map<string, string>();
  let busy = false;
  let error: string | null = null;
  let remoteEnabled = false;
  let unlockGen = 0;
  let plainUploadChain: Promise<unknown> = Promise.resolve();
  let chain: Promise<unknown> = Promise.resolve();

  let snap: CharacterLibrarySnapshot = { unlocked: false, mode: 'locked', busy: false, characters: [], updatedAt: null, error: null };

  function isOpen(): boolean {
    return sessionKey !== null || localPlainMode;
  }

  function emit() {
    const mode: CharacterLibrarySnapshot['mode'] = sessionKey !== null ? 'encrypted' : localPlainMode ? 'local' : 'locked';
    snap = {
      unlocked: mode !== 'locked',
      mode,
      busy,
      characters: [...characters],
      updatedAt: sessionEnv?.story.updatedAt ?? plainUpdatedAt,
      error,
    };
    listeners.forEach((l) => l());
  }

  function serialize<T>(fn: () => Promise<T>): Promise<T> {
    const next = chain.then(fn, fn);
    chain = next.then(() => undefined, () => undefined);
    return next;
  }

  function revokeAllUrls() {
    for (const u of objectUrls.values()) URL.revokeObjectURL(u);
    objectUrls.clear();
    for (const item of plainMedia.values()) item.bytes.fill(0);
    plainMedia.clear();
  }

  function readBase(): number | null {
    try {
      const n = Number(getStorage()?.getItem(CHAR_LIBRARY_META_KEY) ?? '');
      return Number.isFinite(n) && n > 0 ? n : null;
    } catch { return null; }
  }
  function writeBase(v: number | null) {
    try {
      if (v === null) getStorage()?.removeItem(CHAR_LIBRARY_META_KEY);
      else getStorage()?.setItem(CHAR_LIBRARY_META_KEY, String(v));
    } catch { /* ignore */ }
  }

  async function hydrateBlobs(key: CryptoKey, index: MediaIndex) {
    for (const [mid, meta] of index) {
      if (plainMedia.has(mid)) continue;
      let blob = await localStore.getBlob(mid);
      if (!blob && remoteEnabled) {
        blob = await remote.getMedia(mid);
        if (blob) await localStore.putBlob(mid, blob);
      }
      if (!blob) continue;
      try {
        const plain = await openMediaBlob(key, CHAR_LIBRARY_ID, mid, meta, blob);
        plainMedia.set(mid, { type: meta.type, bytes: plain });
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          objectUrls.set(mid, URL.createObjectURL(new Blob([plain as BlobPart], { type: meta.type })));
        }
      } catch { /* skip damaged blob */ }
    }
  }

  async function persistAll(): Promise<void> {
    const usedIds = collectCharMediaIds(characters);
    if (localPlainMode && !sessionKey) {
      const obsoleteIds = [...plainMedia.keys()].filter((oldId) => !usedIds.has(oldId));
      const ts = Math.max(now(), (plainUpdatedAt ?? 0) + 1);
      const mediaIndex = [...usedIds].flatMap((id) => {
        const m = plainMedia.get(id);
        return m ? [{ id, type: m.type }] : [];
      });
      // Commit metadata FIRST so a failed write never destroys blobs referenced by the previous snapshot.
      const snapshotData = { characters: structuredClone(characters), mediaIndex, updatedAt: ts };
      await localStore.putPlain?.(snapshotData);
      plainUpdatedAt = ts;
      for (const oldId of obsoleteIds) {
        const u = objectUrls.get(oldId);
        if (u) URL.revokeObjectURL(u);
        objectUrls.delete(oldId);
        plainMedia.get(oldId)?.bytes.fill(0);
        plainMedia.delete(oldId);
        await localStore.deleteBlob(`plain/${oldId}`).catch(() => undefined);
      }
      emit();
      if (remoteEnabled) {
        // Snapshot image bytes up front so subsequent lock/delete zeroing (`bytes.fill(0)`) cannot corrupt an in-flight upload.
        const uploadMedia = new Map<string, { type: string; bytes: Uint8Array }>();
        for (const m of mediaIndex) {
          const item = plainMedia.get(m.id);
          if (item) uploadMedia.set(m.id, { type: item.type, bytes: item.bytes.slice() });
        }
        plainUploadChain = plainUploadChain.then(async () => {
          try {
            const ids = mediaIndex.map((m) => m.id);
            if (ids.length) {
              const missing = await api.missingPlainCharMedia(ids);
              for (const mid of missing) {
                const m = uploadMedia.get(mid);
                if (m) await api.putPlainCharMedia(mid, m.type, m.bytes);
              }
            }
            await api.putPlainCharacters(snapshotData);
          } catch { /* offline: stays saved locally */ }
        });
      }
      return;
    }
    if (!sessionKey || !sessionEnv) throw new Error('Unlock Master Vault first.');
    const nextIndex: MediaIndex = new Map();
    for (const id of usedIds) {
      const m = sessionIndex.get(id);
      if (m) nextIndex.set(id, m);
    }
    const obsoleteIds = [...sessionIndex.keys()].filter((oldId) => !usedIds.has(oldId));
    const ts = Math.max(now(), sessionEnv.story.updatedAt + 1);
    const meta = { id: CHAR_LIBRARY_ID, title: CHAR_LIBRARY_TITLE, createdAt: sessionEnv.story.createdAt, updatedAt: ts };
    const nextEnv = await updateVault(sessionEnv, sessionKey, meta, JSON.stringify({ version: 1, characters }), nextIndex, { verifiedKey: true });
    const serialized = serializeEnvelope(nextEnv);
    // Commit replacement envelope BEFORE garbage-collecting unreferenced encrypted blobs.
    await localStore.putEnvelope(serialized, meta.updatedAt);
    sessionEnv = nextEnv;
    sessionIndex = nextIndex;
    for (const oldId of obsoleteIds) {
      const u = objectUrls.get(oldId);
      if (u) URL.revokeObjectURL(u);
      objectUrls.delete(oldId);
      plainMedia.get(oldId)?.bytes.fill(0);
      plainMedia.delete(oldId);
      await localStore.deleteBlob(oldId).catch(() => undefined);
    }
    emit();
    if (remoteEnabled) void scheduleEncryptedPush();
  }

  let encryptedPushRunning: Promise<void> | null = null;
  let encryptedPushPending = false;

  function scheduleEncryptedPush(): Promise<void> {
    if (encryptedPushRunning) {
      encryptedPushPending = true;
      return encryptedPushRunning;
    }
    const run = async () => {
      do {
        encryptedPushPending = false;
        await pushToServer();
      } while (encryptedPushPending && remoteEnabled && sessionKey && sessionEnv);
    };
    encryptedPushRunning = run().finally(() => { encryptedPushRunning = null; });
    return encryptedPushRunning;
  }

  async function pushToServer(): Promise<void> {
    if (!sessionKey || !sessionEnv) return;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const curEnv: VaultEnvelopeV2 | null = sessionEnv;
        const curKey: CryptoKey | null = sessionKey;
        if (!curEnv || !curKey) return;
        const serialized = serializeEnvelope(curEnv);
        const ids = curEnv.media;
        if (ids.length) {
          const miss = await remote.missingMedia(ids);
          if (miss.ok) {
            for (const mid of miss.missing) {
              const blob = await localStore.getBlob(mid);
              if (blob) await remote.putMedia(mid, blob);
            }
          }
        }
        const res = await remote.putEnvelope(serialized, readBase());
        if (res.status === 200 && res.json.ok === true) {
          writeBase(curEnv.story.updatedAt);
          if (sessionEnv && sessionEnv !== curEnv) continue;
          return;
        }
        if (res.status === 412 && typeof res.json.envelope === 'string' && typeof res.json.updatedAt === 'number') {
          // Merge remote characters by id (keeping newest updatedAt) instead of blindly overwriting another device's edits.
          const remParsed = parseEnvelope(res.json.envelope);
          if (!remParsed.ok || remParsed.envelope.version !== 2) return;
          const remOpened = await openVaultWithKey(remParsed.envelope, curKey, false);
          const remChars = parseCharacters(remOpened.storyText);
          await hydrateBlobs(curKey, remOpened.index);
          const byId = new Map<string, LibraryCharacter>();
          for (const rc of remChars) byId.set(rc.id, rc);
          for (const lc of characters) {
            const existing = byId.get(lc.id);
            if (!existing || lc.updatedAt >= existing.updatedAt) byId.set(lc.id, lc);
          }
          characters = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
          const mergedIndex: MediaIndex = new Map(remOpened.index);
          for (const [mid, m] of sessionIndex) mergedIndex.set(mid, m);
          const used = collectCharMediaIds(characters);
          for (const mid of [...mergedIndex.keys()]) if (!used.has(mid)) mergedIndex.delete(mid);
          const ts = Math.max(now(), remParsed.envelope.story.updatedAt + 1);
          const meta = { id: CHAR_LIBRARY_ID, title: CHAR_LIBRARY_TITLE, createdAt: remParsed.envelope.story.createdAt, updatedAt: ts };
          const mergedEnv = await updateVault(remParsed.envelope, curKey, meta, JSON.stringify({ version: 1, characters }), mergedIndex, { verifiedKey: true });
          const mergedSerialized = serializeEnvelope(mergedEnv);
          await localStore.putEnvelope(mergedSerialized, ts);
          sessionEnv = mergedEnv;
          sessionIndex = mergedIndex;
          writeBase(res.json.updatedAt);
          emit();
          continue;
        }
        return;
      }
    } catch { /* offline: stays sealed locally */ }
  }

  async function enableLocalInner(): Promise<boolean> {
    if (mv.getSnapshot().unlocked) return ensureUnlockedInner(remoteEnabled);
    if (localPlainMode && !remoteEnabled) return true;
    busy = true;
    error = null;
    emit();
    try {
      let saved = await localStore.getPlain?.() ?? null;
      if (remoteEnabled) {
        const rem = await api.getPlainCharacters().catch(() => ({ ok: false as const }));
        if (rem.ok && rem.data && (!saved || rem.data.updatedAt > saved.updatedAt)) {
          const parsedChars = parseCharacters(JSON.stringify({ characters: rem.data.characters }));
          for (const item of rem.data.mediaIndex) {
            if (!MEDIA_ID_RE.test(item.id)) continue;
            if (!(await localStore.getBlob(`plain/${item.id}`))) {
              const img = await api.getPlainCharMedia(item.id);
              if (img) await localStore.putBlob(`plain/${item.id}`, img.bytes);
            }
          }
          saved = { characters: parsedChars, mediaIndex: rem.data.mediaIndex, updatedAt: rem.data.updatedAt };
          await localStore.putPlain?.(saved);
        }
      }
      revokeAllUrls();
      characters = saved ? parseCharacters(JSON.stringify({ characters: saved.characters })) : [];
      plainUpdatedAt = saved?.updatedAt ?? now();
      if (saved) {
        for (const item of saved.mediaIndex ?? []) {
          if (!MEDIA_ID_RE.test(item.id)) continue;
          const raw = await localStore.getBlob(`plain/${item.id}`);
          if (!raw) continue;
          const copy = new Uint8Array(raw);
          const sniff = sniffImage(copy);
          if (!sniff.ok) continue;
          plainMedia.set(item.id, { type: sniff.type, bytes: copy });
          if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            objectUrls.set(item.id, URL.createObjectURL(new Blob([copy as BlobPart], { type: sniff.type })));
          }
        }
      } else {
        await localStore.putPlain?.({ characters: [], mediaIndex: [], updatedAt: plainUpdatedAt });
      }
      localPlainMode = true;
      busy = false;
      emit();
      return true;
    } catch (e) {
      busy = false;
      error = e instanceof Error ? e.message : 'Could not open local Character Library.';
      emit();
      return false;
    }
  }

  /** Migrates any plain local characters + images into the encrypted Master Vault library once unlocked. */
  async function migratePlainIntoEncrypted(): Promise<void> {
    if (!sessionKey || !sessionEnv) return;
    const saved = await localStore.getPlain?.();
    if (!saved) return;
    const incoming = parseCharacters(JSON.stringify({ characters: saved.characters }));
    let changed = false;
    for (const c of incoming) {
      if (characters.some((x) => x.id === c.id)) continue;
      for (const mid of collectCharMediaIds([c])) {
        if (sessionIndex.has(mid)) continue;
        const raw = await localStore.getBlob(`plain/${mid}`);
        if (!raw) continue;
        const sniff = sniffImage(raw);
        if (!sniff.ok) continue;
        const sealed = await sealMediaBlob(sessionKey, CHAR_LIBRARY_ID, { id: mid, type: sniff.type, bytes: raw });
        await localStore.putBlob(mid, sealed);
        const copy = new Uint8Array(raw);
        sessionIndex.set(mid, { type: sniff.type, size: copy.length });
        plainMedia.set(mid, { type: sniff.type, bytes: copy });
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          objectUrls.set(mid, URL.createObjectURL(new Blob([copy as BlobPart], { type: sniff.type })));
        }
      }
      characters.push(c);
      changed = true;
    }
    if (changed) await persistAll();
    await localStore.clearPlain?.();
  }

  async function ensureUnlockedInner(remoteOn: boolean): Promise<boolean> {
    const wasRemote = remoteEnabled;
    remoteEnabled = remoteOn;
    const mvSnap = mv.getSnapshot();
    if (!mvSnap.unlocked) {
      // When no Master Vault is configured, open passwordless Character Library automatically (with server sync when connected).
      if (!mvSnap.configured) {
        return enableLocalInner();
      }
      lockInner();
      return false;
    }
    if (sessionKey && sessionEnv) {
      if (remoteOn && !wasRemote) void scheduleEncryptedPush();
      return true;
    }
    localPlainMode = false;
    plainUpdatedAt = null;
    busy = true;
    error = null;
    emit();
    try {
      let secret = mv.getPresetSecret('characterLibrary');
      let localRec = await localStore.getEnvelope();
      if (remoteOn) {
        try {
          const got = await remote.getEnvelope();
          if (got.status === 200 && typeof got.json.envelope === 'string' && typeof got.json.updatedAt === 'number') {
            if (!localRec || got.json.updatedAt > localRec.updatedAt) {
              const p = parseEnvelope(got.json.envelope);
              if (p.ok && p.envelope.version === 2) {
                await localStore.putEnvelope(got.json.envelope, p.envelope.story.updatedAt);
                localRec = { envelope: got.json.envelope, updatedAt: p.envelope.story.updatedAt };
                writeBase(p.envelope.story.updatedAt);
              }
            }
          }
        } catch { /* offline */ }
      }

      if (localRec) {
        if (!secret) {
          busy = false;
          error = 'An encrypted Character Library already exists, but its key is missing from this Master Vault. Sync your Master Vault first to avoid overwriting existing characters.';
          emit();
          return false;
        }
        const parsed = parseEnvelope(localRec.envelope);
        if (!parsed.ok || parsed.envelope.version !== 2) {
          busy = false;
          error = 'The stored encrypted Character Library file is damaged and was preserved untouched.';
          emit();
          return false;
        }
        const myGen = unlockGen;
        const unlocked = await unlockVault(parsed.envelope, secret, 'password');
        if (unlockGen !== myGen || !mv.getSnapshot().unlocked) { busy = false; emit(); return false; }
        revokeAllUrls();
        sessionKey = unlocked.key;
        sessionEnv = parsed.envelope;
        sessionIndex = unlocked.index;
        characters = parseCharacters(unlocked.storyText);
        await hydrateBlobs(unlocked.key, unlocked.index);
        if (unlockGen !== myGen || !mv.getSnapshot().unlocked) { lockInner(); return false; }
        await migratePlainIntoEncrypted();
        busy = false;
        emit();
        return true;
      }

      const myGen = unlockGen;
      secret = secret ?? generateStorySecret();
      const ts = now();
      const created = await createVault(
        { id: CHAR_LIBRARY_ID, title: CHAR_LIBRARY_TITLE, createdAt: ts, updatedAt: ts },
        JSON.stringify({ version: 1, characters: [] }),
        [],
        secret,
        false,
      );
      if (unlockGen !== myGen || !mv.getSnapshot().unlocked) { busy = false; emit(); return false; }
      await mv.putPresetSecret('characterLibrary', secret);
      const serialized = serializeEnvelope(created.envelope);
      await localStore.putEnvelope(serialized, ts);
      revokeAllUrls();
      sessionKey = created.key;
      sessionEnv = created.envelope;
      sessionIndex = new Map();
      characters = [];
      // Migrate any existing plain characters FIRST, then upload only the final populated envelope (avoiding an empty envelope race).
      const beforeEnv = sessionEnv;
      await migratePlainIntoEncrypted();
      busy = false;
      emit();
      if (remoteOn && sessionEnv === beforeEnv) void scheduleEncryptedPush();
      return true;
    } catch (e) {
      busy = false;
      error = e instanceof Error ? e.message : 'Could not open the Character Library.';
      emit();
      return false;
    }
  }

  function lockInner() {
    unlockGen++;
    sessionKey = null;
    sessionEnv = null;
    sessionIndex = new Map();
    localPlainMode = false;
    plainUpdatedAt = null;
    characters = [];
    revokeAllUrls();
    busy = false;
    error = null;
    emit();
  }

  mv.subscribe(() => {
    if (!mv.getSnapshot().unlocked) {
      unlockGen++;
      if (sessionKey !== null) lockInner();
    }
  });

  async function storeBytes(bytes: Uint8Array): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
    if (!isOpen()) return { ok: false, reason: 'Open the Character Library first.' };
    const sniff = sniffImage(bytes);
    if (!sniff.ok) return sniff;
    if (localPlainMode && !sessionKey) {
      if (plainMedia.size >= MAX_MEDIA_COUNT_V2) return { ok: false, reason: 'The Character Library has reached its image count limit.' };
      const taken = new Set(plainMedia.keys());
      const id = newMediaId(taken);
      const copy = new Uint8Array(bytes);
      await localStore.putBlob(`plain/${id}`, copy);
      plainMedia.set(id, { type: sniff.type, bytes: copy });
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        objectUrls.set(id, URL.createObjectURL(new Blob([copy as BlobPart], { type: sniff.type })));
      }
      return { ok: true, id };
    }
    if (sessionIndex.size >= MAX_MEDIA_COUNT_V2) return { ok: false, reason: 'The Character Library has reached its image count limit.' };
    const id = newMediaId(sessionIndex);
    const sealed = await sealMediaBlob(sessionKey!, CHAR_LIBRARY_ID, { id, type: sniff.type, bytes });
    await localStore.putBlob(id, sealed);
    const copy = new Uint8Array(bytes);
    sessionIndex.set(id, { type: sniff.type, size: copy.length });
    plainMedia.set(id, { type: sniff.type, bytes: copy });
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      objectUrls.set(id, URL.createObjectURL(new Blob([copy as BlobPart], { type: sniff.type })));
    }
    return { ok: true, id };
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getSnapshot: () => snap,

    ensureUnlocked(remoteOn = remoteEnabled) {
      return serialize(() => ensureUnlockedInner(remoteOn));
    },

    enableLocalMode() {
      return serialize(() => enableLocalInner());
    },

    lock() {
      lockInner();
    },

    upsert(char) {
      return serialize(async () => {
        if (!isOpen()) throw new Error('Open the Character Library first.');
        const clean: LibraryCharacter = {
          ...char,
          name: char.name.trim().slice(0, 120) || 'Unnamed',
          updatedAt: now(),
        };
        const idx = characters.findIndex((c) => c.id === clean.id);
        if (idx >= 0) characters[idx] = clean;
        else characters = [clean, ...characters];
        await persistAll();
      });
    },

    remove(id) {
      return serialize(async () => {
        if (!isOpen()) return;
        characters = characters.filter((c) => c.id !== id);
        await persistAll();
      });
    },

    async putImage(file) {
      if (file.size > MAX_MEDIA_BYTES) return { ok: false, reason: 'Images must be 8 MB or smaller.' };
      const opt = await optimizeImage(file, { enabled: optimizeUploadsEnabled() });
      return serialize(() => storeBytes(opt.bytes));
    },

    putRawImage(bytes) {
      return serialize(() => storeBytes(bytes));
    },

    mediaUrl(id) {
      return id ? objectUrls.get(id) ?? null : null;
    },

    getImageBytes(id) {
      const m = plainMedia.get(id);
      return m ? { type: m.type, bytes: new Uint8Array(m.bytes) } : null;
    },

    importCastFromStory(story, resolveMedia, onlyIds) {
      return serialize(async () => {
        if (!isOpen()) throw new Error('Open the Character Library first.');
        let imported = 0;
        let updated = 0;
        const allow = onlyIds ? new Set(onlyIds) : null;
        for (const c of story.cast) {
          if (allow && !allow.has(c.id)) continue;
          if (!c.name.trim()) continue;
          const existing = characters.find((x) => x.name.trim().toLowerCase() === c.name.trim().toLowerCase());
          let coverId = existing?.cover;
          if (c.portrait) {
            const raw = await resolveMedia(c.portrait);
            if (raw) {
              const stored = await storeBytes(raw.bytes);
              if (stored.ok) coverId = stored.id;
            }
          }
          const fgs: CharacterMediaSlot[] = existing ? [...existing.foregrounds] : [];
          for (const fg of story.foregrounds) {
            if (!fg.character || fg.character.trim().toLowerCase() !== c.name.trim().toLowerCase()) continue;
            if (fgs.some((x) => x.label.toLowerCase() === fg.label.toLowerCase())) continue;
            const raw = await resolveMedia(fg.media);
            if (!raw) continue;
            const stored = await storeBytes(raw.bytes);
            if (stored.ok) fgs.push({ label: fg.label, media: stored.id });
          }
          const sheet = story.sheets?.list.find((sh) => sh.castId === c.id)
            ?? story.sheets?.list.find((sh) => !sh.castId && sh.name.trim().toLowerCase() === c.name.trim().toLowerCase());
          const options = c.context ? { context: structuredClone(c.context) } : {};
          const ts = now();
          if (existing) {
            // Never put imported text under a different character's visibility rules just because the names match.
            const keepProfile = existing.context && c.context;
            const merged: LibraryCharacter = {
              ...existing,
              ...(!keepProfile ? {
                role: existing.role || c.role,
                appearance: existing.appearance || c.appearance,
                personality: existing.personality || c.personality,
                notes: existing.notes || c.notes,
                ...options,
              } : {}),
              ...(!existing.sheet && sheet?.text.trim() && !(keepProfile && c.context?.mode === 'dormant') ? reusableSheet(sheet) : {}),
              ...(coverId ? { cover: coverId } : {}),
              foregrounds: fgs,
              updatedAt: ts,
            };
            characters = characters.map((x) => (x.id === existing.id ? merged : x));
            updated++;
          } else {
            characters = [
              newLibraryCharacter({
                name: c.name,
                summary: libraryBlurb(c),
                role: c.role,
                appearance: c.appearance,
                personality: c.personality,
                notes: c.notes,
                ...options,
                ...(sheet?.text.trim() ? reusableSheet(sheet) : {}),
                isPersona: c.isPlayer,
                hue: c.hue,
                ...(coverId ? { cover: coverId } : {}),
                foregrounds: fgs,
                createdAt: ts,
                updatedAt: ts,
              }),
              ...characters,
            ];
            imported++;
          }
        }
        if (imported > 0 || updated > 0) await persistAll();
        return { imported, updated };
      });
    },

    exportPackage(id) {
      const char = characters.find((c) => c.id === id);
      if (!char) return null;
      const mediaList: MediaExport[] = [];
      for (const mid of collectCharMediaIds([char])) {
        const m = plainMedia.get(mid);
        if (m) mediaList.push({ id: mid, type: m.type, data: toBase64(m.bytes) });
      }
      const payload = JSON.stringify({ format: CHAR_PACKAGE_FORMAT, version: 1, character: char, media: mediaList }, null, 2);
      const slug = char.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'character';
      return { name: `${slug}.sillynexus-character.json`, blob: new Blob([payload], { type: 'application/json' }) };
    },

    importPackage(file) {
      return serialize(async () => {
        if (!isOpen()) return { ok: false as const, message: 'Open the Character Library before importing characters.' };
        try {
          const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
          const isZip = head[0] === 0x50 && head[1] === 0x4b;
          let rawChar: unknown;
          const mediaByKey = new Map<string, Uint8Array>();
          const zipEntryByKey = new Map<string, () => Promise<Uint8Array | null>>();

          if (isZip) {
            const zip = await openZip(file);
            const manifest = zip.entries.find((e) => !e.directory && /(?:^|\/)character\.json$/i.test(e.name));
            if (!manifest) return { ok: false as const, message: 'ZIP archive does not contain character.json.' };
            if (manifest.size > MAX_IMPORT_BYTES) return { ok: false as const, message: 'character.json exceeds the import size limit.' };
            const baseDir = manifest.name.includes('/') ? manifest.name.slice(0, manifest.name.lastIndexOf('/') + 1) : '';
            const jsonText = new TextDecoder('utf-8', { fatal: true }).decode(await zip.read(manifest));
            const doc = JSON.parse(jsonText) as Record<string, unknown>;
            rawChar = isObj(doc.character) ? doc.character : doc;
            // Index ZIP entries lazily (NFC-normalized & path-validated) instead of eagerly decompressing up to 1 GB into RAM.
            for (const e of zip.entries) {
              if (e.directory || e === manifest) continue;
              const rel = (baseDir && e.name.startsWith(baseDir) ? e.name.slice(baseDir.length) : e.name).normalize('NFC');
              if (pathProblem(rel)) continue;
              zipEntryByKey.set(rel, async () => (e.size > MAX_MEDIA_BYTES * 4 ? null : zip.read(e)));
            }
          } else {
            if (file.size > MAX_IMPORT_BYTES) return { ok: false as const, message: 'Character file exceeds the import size limit.' };
            const doc = JSON.parse(await file.text()) as Record<string, unknown>;
            if (doc.format !== CHAR_PACKAGE_FORMAT && !isObj(doc.character)) {
              return { ok: false as const, message: 'Not a SillyNexus character package (.sillynexus-character.json or .zip).' };
            }
            rawChar = doc.character;
            if (Array.isArray(doc.media)) {
              for (const m of doc.media) {
                if (!isObj(m) || typeof m.id !== 'string' || typeof m.data !== 'string') continue;
                const bytes = fromBase64(m.data);
                if (bytes) mediaByKey.set(m.id, bytes);
              }
            }
          }

          if (!isObj(rawChar) || typeof rawChar.name !== 'string' || !rawChar.name.trim()) {
            return { ok: false as const, message: 'Character file is missing a valid name.' };
          }
          const mapped = new Map<string, string>();
          const importRef = async (ref: unknown): Promise<string | undefined> => {
            if (typeof ref !== 'string' || !ref.trim()) return undefined;
            const normRef = ref.normalize('NFC');
            if (mapped.has(normRef)) return mapped.get(normRef);
            let bytes = mediaByKey.get(ref) ?? mediaByKey.get(normRef);
            if (!bytes) {
              const loader = zipEntryByKey.get(normRef) ?? zipEntryByKey.get(ref);
              if (loader) bytes = (await loader()) ?? undefined;
            }
            if (!bytes) return undefined;
            const stored = await storeBytes(bytes);
            if (!stored.ok) return undefined;
            mapped.set(normRef, stored.id);
            return stored.id;
          };
          const importSlots = async (list: unknown): Promise<CharacterMediaSlot[]> => {
            if (!Array.isArray(list)) return [];
            const out: CharacterMediaSlot[] = [];
            for (const x of list.slice(0, 80)) {
              if (!isObj(x) || typeof x.label !== 'string') continue;
              const mid = await importRef(x.media ?? x.image);
              if (mid) out.push({ label: x.label.trim().slice(0, 80) || 'Sprite', media: mid });
            }
            return out;
          };

          const cover = await importRef(rawChar.cover);
          const foregrounds = await importSlots(rawChar.foregrounds);
          const backgrounds = await importSlots(rawChar.backgrounds);
          const illustrations = await importSlots(rawChar.illustrations);
          const ts = now();
          const character = newLibraryCharacter({
            name: rawChar.name.trim().slice(0, 120),
            summary: str(rawChar.summary, 280),
            role: str(rawChar.role, 200),
            appearance: str(rawChar.appearance, 2000),
            personality: str(rawChar.personality, 2000),
            notes: str(rawChar.notes, 4000),
            description: str(rawChar.description, 8000),
            ...parseCharacterOptions(rawChar),
            ...(typeof rawChar.sheet === 'string' && rawChar.sheet.trim() ? { sheet: rawChar.sheet.trim() } : {}),
            language: str(rawChar.language, 40) || 'English',
            isPersona: rawChar.isPersona === true,
            hue: typeof rawChar.hue === 'number' && Number.isFinite(rawChar.hue) ? ((Math.round(rawChar.hue) % 360) + 360) % 360 : 250,
            ...(cover ? { cover } : {}),
            foregrounds,
            backgrounds,
            illustrations,
            createdAt: ts,
            updatedAt: ts,
          });
          characters = [character, ...characters];
          await persistAll();
          return { ok: true as const, character };
        } catch (e) {
          return { ok: false as const, message: e instanceof Error ? e.message : 'Could not import character package.' };
        }
      });
    },

    sync() {
      return serialize(async () => {
        if (!remoteEnabled) return;
        if (localPlainMode && !sessionKey) {
          const usedIds = collectCharMediaIds(characters);
          const mediaIndex = [...usedIds].flatMap((id) => {
            const m = plainMedia.get(id);
            return m ? [{ id, type: m.type }] : [];
          });
          const snapshotData = { characters: structuredClone(characters), mediaIndex, updatedAt: plainUpdatedAt ?? now() };
          try {
            const ids = mediaIndex.map((m) => m.id);
            if (ids.length) {
              const missing = await api.missingPlainCharMedia(ids);
              for (const mid of missing) {
                const m = plainMedia.get(mid);
                if (m) await api.putPlainCharMedia(mid, m.type, m.bytes.slice());
              }
            }
            await api.putPlainCharacters(snapshotData);
          } catch { /* offline */ }
          return;
        }
        if (!sessionEnv) return;
        await scheduleEncryptedPush();
      });
    },

    clearLocal() {
      return serialize(async () => {
        lockInner();
        writeBase(null);
        await localStore.clear();
      });
    },
  };
}

export const characterLibrary = createCharacterLibrary();

/** Copies the cast of imported stories, with its images, into the Character Library. Returns how many were added or updated; throws when the library cannot be opened. */
export async function castToLibrary(stories: readonly Story[], media: readonly MediaExport[]): Promise<number> {
  if (!await characterLibrary.ensureUnlocked(false)) throw new Error('The Character Library could not be opened.');
  const byId = new Map(media.map((m) => [m.id, m]));
  let n = 0;
  for (const story of stories) {
    const r = await characterLibrary.importCastFromStory(story, async (id) => {
      const m = byId.get(id);
      const bytes = m && fromBase64(m.data);
      return bytes ? { type: m.type, bytes } : null;
    });
    n += r.imported + r.updated;
  }
  return n;
}
