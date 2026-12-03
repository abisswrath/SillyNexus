/**
 * Legacy (unencrypted) browser data used by the vault controller: a non-mutating library reader, the explicit
 * single-story removal, vault sync metadata (opaque ids and timestamps only) and the default legacy media adapter.
 * Nothing here creates plaintext backups.
 */
import { LIBRARY_KEY, SAVE_VERSION, hydrateStory, parseStory, type StorageLike } from './storage.ts';
import type { Story } from './types.ts';
import type { LegacyMedia } from './vaultTypes.ts';
import { deleteMedia, exportMedia, listMediaIds } from './media.ts';

export const SYNC_META_KEY = 'sillynexus.vault.sync.v1';
/**
 * Local-only record of the readable copies a protected story was verified against, per legacy story id and kind:
 * the target protected id, a SHA-256 of the exact legacy library entry (kept only while that entry may remain), the
 * legacy image ids it referenced, and the server legacy file revision. Never sent to the server.
 */
export const VERIFIED_KEY = 'sillynexus.vault.verified.v1';
const ID_RE = /^[\w-]{1,64}$/;
const MAX_LEGACY = 100;

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function readList(storage: StorageLike): { data: Record<string, unknown>; list: unknown[] } | null {
  let raw: string | null;
  try { raw = storage.getItem(LIBRARY_KEY); } catch { return null; }
  if (!raw) return null;
  try {
    const data = JSON.parse(raw) as unknown;
    if (!isRec(data) || !Array.isArray(data.stories)) return null;
    return { data, list: data.stories };
  } catch { return null; }
}

/** Reads the old plaintext library without ever writing to it (no `.corrupt` backup, no rewrite). */
export function readLegacyLibrary(storage: StorageLike): Story[] {
  return readLegacyEntries(storage).map((e) => e.story);
}

/** Like `readLegacyLibrary`, plus the exact serialized entry each story came from (for verification and guarded removal). */
export function readLegacyEntries(storage: StorageLike): { story: Story; raw: string }[] {
  const src = readList(storage);
  if (!src) return [];
  const version = typeof src.data.version === 'number' ? src.data.version : 1;
  const out: { story: Story; raw: string }[] = [];
  const seen = new Set<string>();
  for (const s of src.list.slice(0, MAX_LEGACY)) {
    if (isRec(s) && s.engine === 'demo') continue;
    const p = (version === SAVE_VERSION ? hydrateStory(s) : null) ?? parseStory(s, version);
    if (!p) continue;
    const rawId = isRec(s) ? s.id : undefined;
    const id = typeof rawId === 'string' && ID_RE.test(rawId) && !seen.has(rawId) ? rawId : p.id;
    seen.add(id);
    out.push({ story: { ...p, id }, raw: JSON.stringify(s) });
  }
  return out;
}

/**
 * Removes one story from the old library. Re-reads the stored value right before writing and, when `expectRaw` is
 * given, removes only an entry whose serialization is still exactly that; the library key is removed when no story
 * is left. This is the only write the controller ever makes to the legacy library.
 */
export function removeLegacyStory(storage: StorageLike, id: string, expectRaw?: string): boolean {
  const src = readList(storage);
  if (!src) return false;
  const at = src.list.findIndex((s) => isRec(s) && s.id === id);
  if (at < 0) return false;
  if (expectRaw !== undefined && JSON.stringify(src.list[at]) !== expectRaw) return false;
  const rest = src.list.filter((_, i) => i !== at);
  try {
    if (rest.length === 0) storage.removeItem(LIBRARY_KEY);
    else storage.setItem(LIBRARY_KEY, JSON.stringify({ ...src.data, stories: rest }));
    return true;
  } catch { return false; }
}

export interface SyncMeta {
  v: 1;
  base: Record<string, number>;
  tombstones: Record<string, number>;
  /** Stories whose upload lost a concurrent save (the local version was kept on the server as a conflict copy), keyed to the local revision at that time. */
  conflicted: Record<string, number>;
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function numberMap(v: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (isRec(v)) for (const [k, x] of Object.entries(v)) if (ID_RE.test(k) && num(x)) out[k] = x;
  return out;
}

export function readSyncMeta(storage: StorageLike): SyncMeta {
  try {
    const raw = storage.getItem(SYNC_META_KEY);
    if (raw) {
      const d = JSON.parse(raw) as unknown;
      if (isRec(d) && d.v === 1) return { v: 1, base: numberMap(d.base), tombstones: numberMap(d.tombstones), conflicted: numberMap(d.conflicted) };
    }
  } catch { /* fall through to an empty record */ }
  return { v: 1, base: {}, tombstones: {}, conflicted: {} };
}

export function writeSyncMeta(storage: StorageLike, meta: SyncMeta): void {
  try { storage.setItem(SYNC_META_KEY, JSON.stringify(meta)); } catch { /* metadata loss only causes a re-sync */ }
}

export function clearSyncMeta(storage: StorageLike): void {
  try { storage.removeItem(SYNC_META_KEY); } catch { /* nothing to clear */ }
}

export interface VerifiedBrowser { target: string; hash?: string; media: string[] }
export interface VerifiedServer { target: string; updatedAt: number }
export interface VerifiedSource { browser?: VerifiedBrowser; server?: VerifiedServer }

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length <= 128).slice(0, 1000) : []);

export function readVerified(storage: StorageLike): Record<string, VerifiedSource> {
  const out: Record<string, VerifiedSource> = {};
  try {
    const raw = storage.getItem(VERIFIED_KEY);
    const d = raw ? (JSON.parse(raw) as unknown) : null;
    if (!isRec(d)) return out;
    for (const [id, v] of Object.entries(d)) {
      if (!ID_RE.test(id) || !isRec(v)) continue;
      const e: VerifiedSource = {};
      const b = v.browser, s = v.server;
      if (isRec(b) && typeof b.target === 'string' && ID_RE.test(b.target)) {
        e.browser = { target: b.target, media: strings(b.media), ...(typeof b.hash === 'string' && /^[0-9a-f]{64}$/.test(b.hash) ? { hash: b.hash } : {}) };
      }
      if (isRec(s) && typeof s.target === 'string' && ID_RE.test(s.target) && num(s.updatedAt)) e.server = { target: s.target, updatedAt: s.updatedAt };
      if (e.browser || e.server) out[id] = e;
    }
  } catch { /* an unreadable record is treated as absent: copies then count as unverified */ }
  return out;
}

/** Read-modify-write of one source id's entry; an entry with no remaining kind is dropped. */
export function updateVerified(storage: StorageLike, id: string, change: (e: VerifiedSource) => VerifiedSource): boolean {
  const all = readVerified(storage);
  const next = change({ ...all[id] });
  if (next.browser && !next.browser.hash && next.browser.media.length === 0) delete next.browser;
  if (next.browser || next.server) all[id] = next; else delete all[id];
  try {
    if (Object.keys(all).length) storage.setItem(VERIFIED_KEY, JSON.stringify(all)); else storage.removeItem(VERIFIED_KEY);
    return true;
  } catch { return false; }
}

export function clearVerified(storage: StorageLike): void {
  try { storage.removeItem(VERIFIED_KEY); } catch { /* nothing to clear */ }
}

export async function sha256Hex(text: string): Promise<string> {
  const d = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
}

export function defaultLegacyMedia(): LegacyMedia {
  return {
    list: () => listMediaIds(),
    read: (ids) => exportMedia(ids),
    remove: (ids) => deleteMedia(ids),
  };
}

