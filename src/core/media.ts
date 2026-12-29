import type { MediaExport } from './storage.ts';

export const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_DECODE_BYTES = 48 * 1024 * 1024;
export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

const starts = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);

/** Identifies an allowed image purely by its leading magic bytes (without enforcing the 8 MB storage cap). */
export function sniffImageFormat(bytes: Uint8Array): { ok: true; type: ImageType } | { ok: false; reason: string } {
  if (bytes.length === 0) return { ok: false, reason: 'The file is empty.' };
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ok: true, type: 'image/png' };
  if (starts(bytes, [0xff, 0xd8, 0xff])) return { ok: true, type: 'image/jpeg' };
  if (starts(bytes, [0x52, 0x49, 0x46, 0x46]) && starts(bytes, [0x57, 0x45, 0x42, 0x50], 8)) return { ok: true, type: 'image/webp' };
  if (starts(bytes, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return { ok: true, type: 'image/gif' };
  return { ok: false, reason: 'Only PNG, JPEG, WebP and GIF images are supported.' };
}

/** Identifies an allowed image purely by its leading bytes and enforces the 8 MB storage cap. */
export function sniffImage(bytes: Uint8Array): { ok: true; type: ImageType } | { ok: false; reason: string } {
  if (bytes.length === 0) return { ok: false, reason: 'The file is empty.' };
  if (bytes.length > MAX_MEDIA_BYTES) return { ok: false, reason: 'Images must be 8 MB or smaller.' };
  return sniffImageFormat(bytes);
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(b64: string): Uint8Array | null {
  try {
    const s = atob(b64);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

interface MediaRecord {
  id: string;
  blob: Blob;
  type: string;
  size: number;
}

const DB = 'sillynexus-media';
const STORE = 'media';
let dbPromise: Promise<IDBDatabase> | null = null;

function db(): Promise<IDBDatabase> {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => {
        const conn = req.result;
        conn.onclose = () => { dbPromise = null; };
        conn.onversionchange = () => { conn.close(); dbPromise = null; };
        resolve(conn);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error ?? new Error('IndexedDB unavailable'));
      };
    });
  }
  return dbPromise;
}

function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const r = fn(d.transaction(STORE, mode).objectStore(STORE));
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error ?? new Error('IndexedDB error'));
      }),
  );
}

const urls = new Map<string, string>();

/** Where components read and write images while an encrypted story is the active session. */
export interface MediaSink {
  put(file: Blob): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  url(id: string): string | null;
}

let sink: MediaSink | null = null;
let sinkEpoch = 0;
const sinkListeners = new Set<() => void>();

/** Changes whenever the sink is swapped, so views that resolved an id before an unlock finished can resolve it again. */
export const mediaSinkEpoch = (): number => sinkEpoch;
export function subscribeMediaSink(fn: () => void): () => void {
  sinkListeners.add(fn);
  return () => void sinkListeners.delete(fn);
}

/**
 * Installs the active media sink. While one is set, `putImage` and `mediaUrl` never touch the old
 * unencrypted store; `null` restores that legacy behaviour. The other helpers in this file only
 * read or clean up the legacy store (migration).
 */
export function setMediaSink(next: MediaSink | null): void {
  sink = next;
  mediaArrived();
}

/** Something the active sink could not show before is here now: views that found nothing look again. */
export function mediaArrived(): void {
  sinkEpoch++;
  sinkListeners.forEach((fn) => fn());
}

/** Validates and stores an image; returns its content hash (deduplicated). */
export async function putImage(file: Blob): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
  if (sink) return sink.put(file);
  if (file.size > MAX_MEDIA_BYTES) return { ok: false, reason: 'Images must be 8 MB or smaller.' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = sniffImage(bytes);
  if (!kind.ok) return kind;
  try {
    const id = await sha256Hex(bytes);
    await tx('readwrite', (s) => s.put({ id, blob: new Blob([bytes as BlobPart], { type: kind.type }), type: kind.type, size: bytes.length } satisfies MediaRecord));
    return { ok: true, id };
  } catch {
    return { ok: false, reason: 'Could not save the image in browser storage.' };
  }
}

const inflightUrls = new Map<string, Promise<string | null>>();

/** Object URL for a stored image (cached for the session), or null when missing. */
export async function mediaUrl(id: string): Promise<string | null> {
  if (sink) return sink.url(id);
  const cached = urls.get(id);
  if (cached) return cached;
  const running = inflightUrls.get(id);
  if (running) return running;
  const p = (async () => {
    try {
      const rec = (await tx('readonly', (s) => s.get(id))) as MediaRecord | undefined;
      if (!rec) return null;
      const existing = urls.get(id);
      if (existing) return existing;
      const url = URL.createObjectURL(rec.blob);
      urls.set(id, url);
      return url;
    } catch {
      return null;
    } finally {
      inflightUrls.delete(id);
    }
  })();
  inflightUrls.set(id, p);
  return p;
}

export async function listMediaIds(): Promise<string[]> {
  try {
    return ((await tx('readonly', (s) => s.getAllKeys())) as IDBValidKey[]).map(String);
  } catch {
    return [];
  }
}

export async function deleteMedia(ids: Iterable<string>): Promise<number> {
  let n = 0;
  for (const id of ids) {
    try {
      await tx('readwrite', (s) => s.delete(id));
      const u = urls.get(id);
      if (u) URL.revokeObjectURL(u);
      urls.delete(id);
      n++;
    } catch {
      /* keep going */
    }
  }
  return n;
}

export async function exportMedia(ids: Iterable<string>): Promise<MediaExport[]> {
  const out: MediaExport[] = [];
  for (const id of ids) {
    try {
      const rec = (await tx('readonly', (s) => s.get(id))) as MediaRecord | undefined;
      if (rec) out.push({ id, type: rec.type, data: toBase64(new Uint8Array(await rec.blob.arrayBuffer())) });
    } catch {
      /* skip unreadable */
    }
  }
  return out;
}

/** Restores exported media directly into the legacy IDB store after re-validating bytes and hash; returns how many were stored. */
export async function importMedia(list: MediaExport[]): Promise<number> {
  let n = 0;
  for (const m of list) {
    const bytes = fromBase64(m.data);
    if (!bytes) continue;
    const kind = sniffImage(bytes);
    if (!kind.ok) continue;
    if ((await sha256Hex(bytes)) !== m.id) continue;
    try {
      await tx('readwrite', (s) => s.put({ id: m.id, blob: new Blob([bytes as BlobPart], { type: kind.type }), type: kind.type, size: bytes.length } satisfies MediaRecord));
      n++;
    } catch { /* keep going */ }
  }
  return n;
}

/** Media ids not referenced by any of the given reference sets. */
export function orphanIds(candidates: Iterable<string>, stillUsed: Set<string>): string[] {
  return [...new Set(candidates)].filter((id) => !stillUsed.has(id));
}
