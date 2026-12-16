/**
 * Same-device library cover previews (SN-050C). A bounded 2:3 thumbnail of `story.cover` is cached in this browser's
 * IndexedDB, AES-GCM encrypted at rest with a separate non-extractable device key, so locked stories can show a cover
 * without being decrypted. It never touches the vault envelope, the server, sync or backups; the original image bytes,
 * file names and every other story field are never stored. All work is optional: a failure here never affects a story.
 */
import { ART_FRAMES } from './artwork.ts';
import { sniffImage } from './media.ts';
import type { StorageLike } from './storage.ts';

export const COVER_THUMB_WIDTH = 240;
export const COVER_THUMB_HEIGHT = 360;
export const COVER_THUMB_MAX_BYTES = 64 * 1024;
export const COVER_PREF_KEY = 'sillynexus.libraryCovers';
const DB_NAME = 'sillynexus-library-covers';
const CHANNEL = 'sillynexus-library-covers';

export interface CoverThumb { type: string; bytes: Uint8Array }
export interface CoverRow { id: string; rev: number; src: string; type: string; iv: Uint8Array; data: Uint8Array }
/** Generation tokens kept in the same database: `gen` changes on clear/opt-out, `idGen` on deleting one story. */
export interface CoverTokens { gen: number; idGen: number }
export interface CoverBackend {
  tokens(id: string): Promise<CoverTokens>;
  /** The device key. Without `create` a missing key yields null; with it, one is made non-extractable only while `gen` still matches. */
  key(create: false | { gen: number }): Promise<CryptoKey | null>;
  get(id: string): Promise<CoverRow | undefined>;
  /** Atomic read-modify-write: `fn` runs inside the transaction only while `tok` is still current (else false is returned); a row replaces, null deletes, undefined leaves. */
  update(id: string, tok: CoverTokens, fn: (cur: CoverRow | undefined) => CoverRow | null | undefined): Promise<boolean>;
  /** Deletes one story's row and invalidates its in-flight writers in every tab. */
  remove(id: string): Promise<void>;
  /** Removes every row and the device key and invalidates all in-flight writers in every tab. */
  clear(): Promise<void>;
}
/** In-memory backend with the same token semantics as the IndexedDB one (tests, and any environment without IndexedDB). */
export function createMemoryCoverBackend(): CoverBackend & { rows: Map<string, CoverRow>; hasKey(): boolean } {
  const rows = new Map<string, CoverRow>();
  const ids = new Map<string, number>();
  let gen = 0;
  let key: CryptoKey | null = null;
  return {
    rows,
    hasKey: () => key !== null,
    async tokens(id) { return { gen, idGen: ids.get(id) ?? 0 }; },
    async key(create) {
      if (key || !create) return key;
      const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      if (create.gen !== gen) return null;
      return (key ??= fresh);
    },
    async get(id) { return rows.get(id); },
    async update(id, tok, fn) {
      if (tok.gen !== gen || tok.idGen !== (ids.get(id) ?? 0)) return false;
      const n = fn(rows.get(id));
      if (n === null) rows.delete(id); else if (n) rows.set(id, n);
      return true;
    },
    async remove(id) { rows.delete(id); ids.set(id, (ids.get(id) ?? 0) + 1); },
    async clear() { rows.clear(); ids.clear(); key = null; gen++; },
  };
}
export interface CoverRuntime {
  backend: CoverBackend | null;
  encode: (bytes: Uint8Array, type: string) => Promise<CoverThumb | null>;
  prefs: StorageLike | null;
  broadcast: boolean;
}

// ---------- thumbnail ----------
/** Center-crops to 2:3 (never upscales) and re-encodes; canvas output carries no metadata. Null where unsupported. */
async function browserEncode(bytes: Uint8Array, type: string): Promise<CoverThumb | null> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') return null;
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type }));
    const ratio = ART_FRAMES.scene[0] / ART_FRAMES.scene[1];
    const cw = Math.min(bmp.width, bmp.height * ratio);
    const ch = Math.min(bmp.height, bmp.width / ratio);
    const scale = Math.min(1, COVER_THUMB_WIDTH / cw, COVER_THUMB_HEIGHT / ch);
    const tw = Math.max(1, Math.round(cw * scale));
    const th = Math.max(1, Math.round(ch * scale));
    const canvas = new OffscreenCanvas(tw, th);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, (bmp.width - cw) / 2, (bmp.height - ch) / 2, cw, ch, 0, 0, tw, th);
    for (const [t, q] of [['image/webp', 0.8], ['image/webp', 0.6], ['image/webp', 0.4], ['image/jpeg', 0.5], ['image/jpeg', 0.3]] as const) {
      const out = await canvas.convertToBlob({ type: t, quality: q });
      if (out.type === t && out.size <= COVER_THUMB_MAX_BYTES) return { type: t, bytes: new Uint8Array(await out.arrayBuffer()) };
    }
    return null;
  } catch { return null; } finally { try { bmp?.close(); } catch { /* already closed */ } }
}

// ---------- IndexedDB backend ----------
const idbDone = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error ?? new Error('Browser storage failed.'));
  tx.onabort = () => reject(tx.error ?? new Error('Browser storage failed.'));
});
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(new Error('Browser storage is unavailable.'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('rows', { keyPath: 'id' });
      req.result.createObjectStore('keys', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Browser storage failed.'));
    req.onblocked = () => reject(new Error('Browser storage is blocked by another tab.'));
  });
}
async function withDb<T>(body: (db: IDBDatabase) => Promise<T>): Promise<T> {
  const db = await openDb();
  try { return await body(db); } finally { db.close(); }
}
const req = <T>(r: IDBRequest<T>) => new Promise<T>((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });

type NumRow = { id: string; n: number };
const num = (r: unknown) => (r as NumRow | undefined)?.n ?? 0;
const idKey = (id: string) => `id:${id}`;

export function createIdbCoverBackend(): CoverBackend {
  return {
    tokens: (id) => withDb(async (db) => {
      const st = db.transaction('keys', 'readonly').objectStore('keys');
      const [g, i] = await Promise.all([req(st.get('gen')), req(st.get(idKey(id)))]);
      return { gen: num(g), idGen: num(i) };
    }),
    key: (create) => withDb(async (db) => {
      const have = (await req(db.transaction('keys', 'readonly').objectStore('keys').get('device')) as { key: CryptoKey } | undefined)?.key;
      if (have || !create) return have ?? null;
      const fresh = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      // another tab may have created one meanwhile (the stored one wins) or cleared everything (then none is made)
      const tx = db.transaction('keys', 'readwrite');
      const st = tx.objectStore('keys');
      const done = idbDone(tx);
      const [g, cur] = await Promise.all([req(st.get('gen')), req(st.get('device'))]) as [unknown, { key: CryptoKey } | undefined];
      let out: CryptoKey | null = cur?.key ?? null;
      if (!cur && num(g) === create.gen) { st.put({ id: 'device', key: fresh }); out = fresh; }
      await done;
      return out;
    }),
    get: (id) => withDb(async (db) => await req(db.transaction('rows', 'readonly').objectStore('rows').get(id)) as CoverRow | undefined),
    update: (id, tok, fn) => withDb(async (db) => {
      const tx = db.transaction(['rows', 'keys'], 'readwrite');
      const rows = tx.objectStore('rows');
      const keys = tx.objectStore('keys');
      const done = idbDone(tx);
      let applied = false;
      try {
        const [g, i, cur] = await Promise.all([req(keys.get('gen')), req(keys.get(idKey(id))), req(rows.get(id))]) as [unknown, unknown, CoverRow | undefined];
        if (num(g) === tok.gen && num(i) === tok.idGen) {
          applied = true;
          const next = fn(cur);
          if (next === null) rows.delete(id); else if (next) rows.put(next);
        }
      } catch (e) { try { tx.abort(); } catch { /* finished */ } await done.catch(() => undefined); throw e; }
      await done;
      return applied;
    }),
    remove: (id) => withDb(async (db) => {
      const tx = db.transaction(['rows', 'keys'], 'readwrite');
      const keys = tx.objectStore('keys');
      const done = idbDone(tx);
      const cur = await req(keys.get(idKey(id)));
      tx.objectStore('rows').delete(id);
      keys.put({ id: idKey(id), n: num(cur) + 1 });
      await done;
    }),
    clear: () => withDb(async (db) => {
      const tx = db.transaction(['rows', 'keys'], 'readwrite');
      const keys = tx.objectStore('keys');
      const done = idbDone(tx);
      const g = await req(keys.get('gen'));
      tx.objectStore('rows').clear();
      keys.clear();
      keys.put({ id: 'gen', n: num(g) + 1 });
      await done;
    }),
  };
}

// ---------- state ----------
let runtime: CoverRuntime = { backend: null, encode: browserEncode, prefs: null, broadcast: true };
let memOff = false;
let globalEpoch = 0;
const idEpoch = new Map<string, number>();
const inflight = new Map<string, { src: string; rev: number; hasMedia: boolean; p: Promise<void> }>();
const listeners = new Set<(id: string | null) => void>();
let problem: string | null = null;
let channel: BroadcastChannel | null = null;
let storageHooked = false;

/** Test hook: replaces the backend, encoder or preference storage; null restores the defaults. */
export function __setLibraryCoversRuntime(next: Partial<CoverRuntime> | null): void {
  channel?.close(); channel = null;
  if (storageHooked) { globalThis.removeEventListener?.('storage', onStorage); storageHooked = false; }
  runtime = { backend: null, encode: browserEncode, prefs: null, broadcast: true, ...(next ?? {}) };
  memOff = false; problem = null; globalEpoch++; idEpoch.clear(); inflight.clear();
}
const backend = (): CoverBackend => (runtime.backend ??= createIdbCoverBackend());
const prefs = (): StorageLike | null => { try { return runtime.prefs ?? globalThis.localStorage ?? null; } catch { return null; } };

export function libraryCoversSupported(): boolean {
  return !!globalThis.crypto?.subtle && (!!runtime.backend || typeof indexedDB !== 'undefined');
}
/** Default on; an explicit opt-out wins. An unreadable preference store fails closed (no previews). */
export function libraryCoversEnabled(): boolean {
  if (memOff) return false;
  const p = prefs();
  if (!p) return false;
  try { return p.getItem(COVER_PREF_KEY) !== 'off'; } catch { return false; }
}
/** A truthful reason previews are not working right now, or null. */
export function libraryCoverProblem(): string | null {
  if (!libraryCoversSupported()) return 'This browser cannot keep encrypted cover previews.';
  return problem;
}

function chan(): BroadcastChannel | null {
  if (!storageHooked && runtime.broadcast && typeof globalThis.addEventListener === 'function') {
    // fallback path for browsers without BroadcastChannel; harmless duplicate otherwise
    globalThis.addEventListener('storage', onStorage);
    storageHooked = true;
  }
  if (channel || !runtime.broadcast || typeof BroadcastChannel === 'undefined') return channel;
  try {
    channel = new BroadcastChannel(CHANNEL);
    (channel as unknown as { unref?: () => void }).unref?.();
    // null means a global change (clear, opt-out, re-enable) made by another tab
    channel.onmessage = (e: MessageEvent) => { if (typeof e.data === 'string') deliver(e.data); else externalChange(); };
  } catch { channel = null; }
  return channel;
}
function onStorage(e: StorageEvent) { if (e.key === COVER_PREF_KEY || e.key === null) externalChange(); }
/** Another tab changed the preference or cleared everything: drop local in-flight work, re-read the preference, tell the UI once. */
function externalChange() {
  globalEpoch++;
  inflight.clear();
  try { if (prefs()?.getItem(COVER_PREF_KEY) !== 'off') memOff = false; } catch { /* stays as it is */ }
  deliver(null);
}
/** Test hook: behaves as if another tab changed the preference or cleared the cache. */
export function __simulateExternalCoverChange(): void { externalChange(); }
function setProblem(next: string | null) {
  if (problem === next) return;
  problem = next;
  deliver(null);
}
function deliver(id: string | null) { for (const l of [...listeners]) { try { l(id); } catch { /* a faulty listener must not break others */ } } }
function notify(id: string | null) {
  deliver(id);
  try { chan()?.postMessage(id); } catch { /* other tabs refresh on their next read */ }
}
/** Called when a cover for `id` (or, with null, every cover) may have changed. */
export function subscribeLibraryCovers(fn: (storyId: string | null) => void): () => void {
  listeners.add(fn);
  chan();
  return () => { listeners.delete(fn); };
}

/** Turning off clears every preview now and stops new ones; turning on only allows new ones after an unlock/import. */
export async function setLibraryCoversEnabled(enabled: boolean): Promise<void> {
  if (!enabled) {
    memOff = false;
    globalEpoch++;
    inflight.clear();
    let prefErr: unknown = null;
    try { const p = prefs(); if (!p) throw new Error('Browser storage is unavailable.'); p.setItem(COVER_PREF_KEY, 'off'); } catch (e) { prefErr = e; memOff = true; }
    try { if (libraryCoversSupported()) await backend().clear(); } catch (e) { setProblem('Cover previews could not be cleared from this device.'); throw e; } finally { notify(null); }
    if (prefErr) throw prefErr;
    setProblem(null);
    return;
  }
  const p = prefs();
  if (!p) throw new Error('Browser storage is unavailable.');
  // A previous opt-out may have persisted even though its IndexedDB purge failed.
  if (!libraryCoversEnabled()) await clearLibraryCovers();
  p.removeItem(COVER_PREF_KEY);
  memOff = false;
  setProblem(null);
  notify(null);
}

// ---------- crypto ----------
const aadLegacy = (id: string) => new TextEncoder().encode(`sn-cover-v1|${id}`);
const aadV2 = (id: string, src: string, type: string) => new TextEncoder().encode(`sn-cover-v2|${id}|${src}|${type}`);
async function seal(id: string, src: string, t: CoverThumb, key: CryptoKey): Promise<{ iv: Uint8Array; data: Uint8Array }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: aadV2(id, src, t.type) as BufferSource }, key, t.bytes as BufferSource));
  return { iv, data };
}

/** The cached preview, only when it was made for exactly this entry revision. Null for anything missing, stale or damaged; never creates a key. */
export async function readLibraryCover(id: string, updatedAt: number): Promise<Blob | null> {
  if (!libraryCoversEnabled() || !libraryCoversSupported()) return null;
  try {
    const row = await backend().get(id);
    if (!row || row.rev !== updatedAt) return null;
    const key = await backend().key(false);
    if (!key) return null;
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv as BufferSource, additionalData: aadV2(id, row.src, row.type) as BufferSource }, key, row.data as BufferSource);
    } catch {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv as BufferSource, additionalData: aadLegacy(id) as BufferSource }, key, row.data as BufferSource);
    }
    return new Blob([plain], { type: row.type });
  } catch { return null; }
}

// ---------- writers (used by the vault controller; never throw) ----------
export interface CoverInput {
  /** The story's cover media id: identifies the image without reading it. */
  src: string;
  /** The image, or null when its bytes are not available (a retained thumbnail is then only re-stamped). */
  media: Blob | { type: string; bytes: Uint8Array } | null;
}
const bump = (id: string) => { const n = (idEpoch.get(id) ?? 0) + 1; idEpoch.set(id, n); return n; };

/**
 * After a committed save, unlock, or seal at revision `rev`: stamps a retained thumbnail, regenerates when the cover changed,
 * or drops it when the story has none. The caller must pass bytes it will not zero. Every write is checked inside its IndexedDB
 * transaction against generation tokens read before any decoding, so a job already running in another tab cannot land after a
 * delete, clear or opt-out (whatever the delivery order of messages).
 */
export function recordLibraryCover(id: string, rev: number, cover: CoverInput | null): Promise<void> {
  if (!libraryCoversEnabled() || !libraryCoversSupported()) return Promise.resolve();
  const same = inflight.get(id);
  const hasMedia = !!cover?.media;
  if (cover && same && same.src === cover.src && same.rev === rev && (!hasMedia || same.hasMedia)) return same.p;
  const g = globalEpoch;
  const e = bump(id);
  const valid = () => g === globalEpoch && e === idEpoch.get(id) && libraryCoversEnabled();
  const self: { p?: Promise<void> } = {};
  const p = (async () => {
    try {
      const tok = await backend().tokens(id);
      let wrote = false;
      let failed = false;
      if (!cover) {
        await backend().update(id, tok, (cur) => { if (valid() && cur && cur.rev <= rev) { wrote = true; return null; } return undefined; });
      } else {
        let kept = false;
        await backend().update(id, tok, (cur) => {
          if (valid() && cur && cur.src === cover.src && cur.rev <= rev) { kept = true; return { ...cur, rev }; }
          return undefined;
        });
        if (kept) wrote = true;
        else if (cover.media && valid()) {
          const bytes = cover.media instanceof Blob ? new Uint8Array(await cover.media.arrayBuffer()) : cover.media.bytes;
          const sniff = sniffImage(bytes);
          const thumb = sniff.ok && valid() ? await runtime.encode(bytes, sniff.type) : null;
          const fits = !!thumb && thumb.bytes.length > 0 && thumb.bytes.length <= COVER_THUMB_MAX_BYTES && /^image\/(webp|jpeg)$/.test(thumb.type);
          if (valid()) {
            const key = fits ? await backend().key({ gen: tok.gen }) : null;
            const sealed = fits && key ? await seal(id, cover.src, thumb!, key) : null;
            failed = !sealed;
            const applied = await backend().update(id, tok, (cur) => {
              if (!valid() || (cur && cur.rev > rev)) return undefined;
              wrote = true;
              // never leave an older cover showing for a new image
              return sealed ? { id, rev, src: cover.src, type: thumb!.type, iv: sealed.iv, data: sealed.data } : cur ? null : undefined;
            });
            if (!applied) { wrote = false; failed = false; }
          }
        }
      }
      if (valid()) setProblem(failed ? 'A cover preview could not be created for some stories.' : wrote ? null : problem);
      if (wrote && valid()) notify(id);
    } catch {
      if (valid()) setProblem('Cover previews could not be saved on this device.');
    } finally {
      if (inflight.get(id)?.p === self.p) inflight.delete(id);
    }
  })();
  self.p = p;
  if (cover) inflight.set(id, { src: cover.src, rev, hasMedia, p });
  return p;
}

/** Local deletion or a synchronized tombstone: removes the preview and invalidates in-flight work for this story in every tab. */
export async function removeLibraryCover(id: string): Promise<void> {
  bump(id);
  inflight.delete(id);
  if (!libraryCoversSupported()) return;
  try { await backend().remove(id); } catch { setProblem('A cover preview could not be removed from this device.'); }
  notify(id);
}

/** "Clear this browser": removes every preview and the device key, invalidating in-flight work in every tab. Rejects if storage could not be cleared. */
export async function clearLibraryCovers(): Promise<void> {
  globalEpoch++;
  inflight.clear();
  if (!libraryCoversSupported()) return;
  try { await backend().clear(); } catch (e) { setProblem('Cover previews could not be cleared from this device.'); throw e; } finally { notify(null); }
}
