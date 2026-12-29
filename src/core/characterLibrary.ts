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
import { parseCard, isPng, readCardPng } from './characterCard.ts';
import { CARD_IN_CHARACTERS, otherJson, otherText, otherZip, STORY_IN_CHARACTERS } from './otherFiles.ts';
import { openZip, ZipError } from './zipReader.ts';
import { pathProblem } from './storyPackage.ts';
import { MAX_IMPORT_BYTES, MAX_SAVE_BYTES, parseCharacterOptions } from './storage.ts';
import { MAX_MEDIA_COUNT_V2 } from './vaultEnvelope.ts';
import { generateStorySecret, masterVault, type MasterVaultController } from './masterVault.ts';

export const CHAR_LIBRARY_ID = 'character-library';
export const CHAR_LIBRARY_TITLE = 'Character library';
export const CHAR_LIBRARY_META_KEY = 'sillynexus.charLibraryMeta.v1';
export const CHAR_PACKAGE_FORMAT = 'sillynexus.character';
/** Their images are all open at once, so a library cannot grow forever on a phone. Checked when one is added, never when they are read. */
export const MAX_LIBRARY_CHARACTERS = 1000;
/** The page offers a way on from this one. */
export const LIBRARY_OF_ANOTHER_VAULT = 'Your encrypted Character Library was saved with another Master Vault, and this one does not have its key. If another device still has that vault, open SillyNexus there first so it can sync.';
const NO_SERVER = 'Your server did not answer, so your Character Library cannot be taken out of the Master Vault yet. Nothing was changed. Try again when you are connected.';
const LIBRARY_FULL = 'Your Character Library is full: it holds 1,000 characters. Delete some you no longer use and try again.';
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
  /** This device holds changes that the connected server has not confirmed, and is not sending them right now. */
  unsynced: boolean;
}

/** What the server held when this copy was last in step with it: its date, and the date of each of its characters. */
interface PlainSynced { at: number; seen: Record<string, number> }

export interface PlainCharRecord {
  characters: LibraryCharacter[];
  mediaIndex: Array<{ id: string; type: string }>;
  updatedAt: number;
  /** Missing until this copy has met the server. */
  synced?: PlainSynced;
}

type PlainCopy = Pick<PlainCharRecord, 'characters' | 'updatedAt' | 'synced'>;

/**
 * What a device should hold once it has met the server's copy (null: the server has none). Both sides may have added, edited or
 * deleted characters since they were last in step, and nothing of that may be lost. When both edited one, the later edit wins.
 */
function meetPlainLibrary(mine: PlainCopy, theirs: Pick<PlainCopy, 'characters' | 'updatedAt'> | null, next: (after: number) => number): PlainCopy {
  if (!theirs) return { ...mine, synced: undefined };
  // A copy older than the one seen before is a restored backup. It says nothing about what was deleted since.
  const synced = mine.synced && mine.synced.at <= theirs.updatedAt ? mine.synced : undefined;
  const seen: Record<string, number> = synced?.seen ?? {};
  const inStep: PlainCopy = { ...theirs, synced: { at: theirs.updatedAt, seen: Object.fromEntries(theirs.characters.map((c) => [c.id, c.updatedAt])) } };
  if (synced?.at === mine.updatedAt) return inStep;
  if (synced?.at === theirs.updatedAt) return mine;
  const here = new Set(mine.characters.map((c) => c.id));
  const kept = new Map<string, LibraryCharacter>();
  // Known to both once and no longer here: deleted on this device.
  for (const c of theirs.characters) if (here.has(c.id) || seen[c.id] !== c.updatedAt) kept.set(c.id, c);
  for (const c of mine.characters) {
    // Untouched here, so what the server says about it counts, also when it is gone there.
    if (seen[c.id] === c.updatedAt) continue;
    const other = kept.get(c.id);
    if (!other || seen[c.id] === other.updatedAt || c.updatedAt > other.updatedAt) kept.set(c.id, c);
  }
  const characters = [...kept.values()];
  if (characters.length === theirs.characters.length && characters.every((c) => theirs.characters.includes(c))) return inStep;
  return { characters: characters.sort((a, b) => b.updatedAt - a.updatedAt), updatedAt: next(theirs.updatedAt), synced: inStep.synced };
}

export interface CharLocalStore {
  getEnvelope(): Promise<{ envelope: string; updatedAt: number } | null>;
  putEnvelope(envelope: string, updatedAt: number): Promise<void>;
  /** Removes the encrypted library with its images, not the one without a password. */
  clearEnvelope(): Promise<void>;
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
    async clearEnvelope() {
      env = null;
      for (const k of [...blobs.keys()]) if (!k.startsWith('plain/')) blobs.delete(k);
    },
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
  const drop = (record: string, owns: (image: string) => boolean) => withDb(async (db) => {
    const tx = db.transaction(['meta', 'blobs'], 'readwrite');
    tx.objectStore('meta').delete(record);
    const cur = tx.objectStore('blobs').openCursor();
    await new Promise<void>((resolve, reject) => {
      cur.onsuccess = () => {
        const c = cur.result;
        if (c) {
          if (typeof c.key === 'string' && owns(c.key)) c.delete();
          c.continue();
        } else resolve();
      };
      cur.onerror = () => reject(cur.error ?? new Error('Cursor failed'));
    });
    await txDone(tx);
  }).catch(() => undefined);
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
    clearEnvelope: () => drop('current', (id) => !id.startsWith('plain/')),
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
    clearPlain: () => drop('plain-local', (id) => id.startsWith('plain/')),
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
  deleteEnvelope(base: number): Promise<{ status: number }>;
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
    deleteEnvelope: (base) => req('/api/character-library', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base }) }),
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
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function parseSlots(raw: unknown): CharacterMediaSlot[] {
  if (!Array.isArray(raw)) return [];
  const out: CharacterMediaSlot[] = [];
  for (const x of raw) {
    if (!isObj(x) || typeof x.label !== 'string' || typeof x.media !== 'string') continue;
    if (MEDIA_ID_RE.test(x.media)) out.push({ label: x.label.trim() || 'Artwork', media: x.media });
  }
  return out;
}

/** Reads stored or synced characters whole. Limits belong where something is added: what is left out here is lost with the next save. */
function parseCharacters(text: string): LibraryCharacter[] {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return []; }
  const arr = isObj(raw) && Array.isArray(raw.characters) ? raw.characters : [];
  const out: LibraryCharacter[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    if (!isObj(item) || typeof item.name !== 'string' || !item.name.trim()) continue;
    const id = typeof item.id === 'string' && /^ch_[\w-]{1,61}$/.test(item.id) && !seen.has(item.id) ? item.id : newId('ch');
    seen.add(id);
    const hue = typeof item.hue === 'number' && Number.isFinite(item.hue) ? ((Math.round(item.hue) % 360) + 360) % 360 : 250;
    const cover = typeof item.cover === 'string' && MEDIA_ID_RE.test(item.cover) ? item.cover : undefined;
    out.push({
      id,
      name: item.name.trim(),
      summary: str(item.summary),
      role: str(item.role),
      appearance: str(item.appearance),
      personality: str(item.personality),
      notes: str(item.notes),
      description: str(item.description),
      ...parseCharacterOptions(item),
      ...(typeof item.sheet === 'string' && item.sheet.trim() ? { sheet: item.sheet } : {}),
      language: str(item.language) || 'English',
      isPersona: item.isPersona === true,
      hue,
      ...(cover ? { cover } : {}),
      foregrounds: parseSlots(item.foregrounds),
      backgrounds: parseSlots(item.backgrounds),
      illustrations: parseSlots(item.illustrations),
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

function profileTexts(c: Pick<Character, 'role' | 'appearance' | 'personality' | 'notes' | 'context'>): string[] {
  const more = [c.context?.summary ?? '', ...(c.context?.fields ?? []).map((f) => `${f.label}: ${f.text}`)].join('\n');
  return [c.role, c.appearance, c.personality, c.notes, more].map((t) => t.trim());
}
const libraryTexts = (c: LibraryCharacter): string[] => profileTexts({ ...c, notes: [c.description, c.notes].filter(Boolean).join('\n\n') });

/** A story's character is one the library has when it holds everything the story says about them. The name alone proves nothing. */
function holdsProfile(mine: LibraryCharacter, c: Character): boolean {
  const known = libraryTexts(mine);
  return profileTexts(c).every((t, i) => !t || t === known[i]);
}

/** "Alice" and "Alice (2)" were both called Alice. */
const plainName = (name: string): string => name.trim().replace(/ \(\d+\)$/, '').toLowerCase();
const listed = (names: readonly string[]): string => (names.length > 5 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', '));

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
  /**
   * Saves the characters without a password, before the Master Vault is removed: their key is only in it. Throws when that cannot be done
   * now. The library then stays as it was, and so should the vault.
   */
  leaveVault(remoteOn?: boolean): Promise<void>;
  /** Gives up an encrypted library whose key is not in this Master Vault. The new one starts with the characters saved without a password. */
  startOver(remoteOn?: boolean): Promise<boolean>;
  lock(): void;
  upsert(char: LibraryCharacter): Promise<void>;
  remove(id: string): Promise<void>;
  /** Encrypts and adds an image (or optimized upload) to the unlocked Character Library, returning its media id. */
  putImage(file: Blob): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  /** Stores already-validated raw image bytes into the unlocked Character Library. */
  putRawImage(bytes: Uint8Array): Promise<{ ok: true; id: string } | { ok: false; reason: string }>;
  mediaUrl(id: string | undefined): string | null;
  getImageBytes(id: string): { type: string; bytes: Uint8Array } | null;
  /** Copies cast members, their covers and linked sprites from a story. `notes` tells the player what did not go in as it was. */
  importCastFromStory(
    story: Story,
    resolveMedia: (mediaId: string) => Promise<{ type: string; bytes: Uint8Array } | null>,
    onlyIds?: readonly string[],
  ): Promise<{ imported: number; updated: number; notes: string[] }>;
  /** Exports one character + all its images as a standalone JSON character package. Throws when it would be too large to import again. */
  exportPackage(id: string): { name: string; blob: Blob } | null;
  /** Imports a standalone `.json` or `.zip` character package (with images) into the Character Library. */
  importPackage(file: File): Promise<{ ok: true; character: LibraryCharacter; notes: string[] } | { ok: false; message: string }>;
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
  let plainSynced: PlainSynced | undefined;
  let characters: LibraryCharacter[] = [];
  const plainMedia = new Map<string, { type: string; bytes: Uint8Array }>();
  const objectUrls = new Map<string, string>();
  let busy = false;
  let error: string | null = null;
  let remoteEnabled = false;
  /** Between taking the characters out of the vault and its removal. Nothing may put them back in. */
  let leaving = false;
  let unlockGen = 0;
  let plainPushing: Promise<void> | null = null;
  let plainPushAgain = false;
  let chain: Promise<unknown> = Promise.resolve();

  let snap: CharacterLibrarySnapshot = { unlocked: false, mode: 'locked', busy: false, characters: [], updatedAt: null, error: null, unsynced: false };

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
      unsynced: remoteEnabled && !busy && (sessionEnv ? !encryptedPushRunning && sessionEnv.story.updatedAt !== readBase()
        : localPlainMode && !plainPushing && plainPending()),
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
      const open = async (blob: Uint8Array | null) => (blob ? openMediaBlob(key, CHAR_LIBRARY_ID, mid, meta, blob).catch(() => null) : null);
      let plain = await open(await localStore.getBlob(mid));
      if (!plain && remoteEnabled) {
        // There is none here, or it is damaged, or an earlier Master Vault left it behind.
        const blob = await remote.getMedia(mid);
        plain = await open(blob);
        if (blob && plain) await localStore.putBlob(mid, blob);
      }
      if (!plain) continue;
      plainMedia.set(mid, { type: meta.type, bytes: plain });
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        objectUrls.set(mid, URL.createObjectURL(new Blob([plain as BlobPart], { type: meta.type })));
      }
    }
  }

  /** Whether this device has something to tell the server. A library that never held anything has not. */
  function plainPending(): boolean {
    return plainSynced ? plainSynced.at !== plainUpdatedAt : characters.length > 0;
  }

  function plainRecord(): PlainCharRecord {
    const mediaIndex = [...collectCharMediaIds(characters)].flatMap((id) => {
      const m = plainMedia.get(id);
      return m ? [{ id, type: m.type }] : [];
    });
    return { characters: structuredClone(characters), mediaIndex, updatedAt: plainUpdatedAt ?? 0, synced: plainSynced };
  }

  async function dropPlainImages(ids: Iterable<string>): Promise<void> {
    for (const id of ids) {
      const u = objectUrls.get(id);
      if (u) URL.revokeObjectURL(u);
      objectUrls.delete(id);
      plainMedia.get(id)?.bytes.fill(0);
      plainMedia.delete(id);
      await localStore.deleteBlob(`plain/${id}`).catch(() => undefined);
    }
  }

  /** Loads the images the characters use, from this device or else from the server. One that is missing is tried again next time. */
  async function loadPlainImages(): Promise<void> {
    let failed = 0;
    for (const id of collectCharMediaIds(characters)) {
      if (plainMedia.has(id)) continue;
      let raw = await localStore.getBlob(`plain/${id}`);
      if (!raw && remoteEnabled && failed < 3) {
        raw = (await api.getPlainCharMedia(id))?.bytes ?? null;
        if (raw) await localStore.putBlob(`plain/${id}`, raw);
        else failed++;
      }
      if (!raw) continue;
      const copy = new Uint8Array(raw);
      const sniff = sniffImage(copy);
      if (!sniff.ok) continue;
      plainMedia.set(id, { type: sniff.type, bytes: copy });
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        objectUrls.set(id, URL.createObjectURL(new Blob([copy as BlobPart], { type: sniff.type })));
      }
    }
  }

  /** Brings the server's copy into the open library. Runs inside the chain. */
  async function takeIn(theirs: api.PlainCharacters | null): Promise<void> {
    const before = collectCharMediaIds(characters);
    const met = meetPlainLibrary(
      { characters, updatedAt: plainUpdatedAt ?? 0, synced: plainSynced },
      theirs && { characters: parseCharacters(JSON.stringify({ characters: theirs.characters })), updatedAt: theirs.updatedAt },
      (after) => Math.max(now(), after + 1),
    );
    characters = met.characters;
    plainUpdatedAt = met.updatedAt;
    plainSynced = met.synced;
    await loadPlainImages();
    await localStore.putPlain?.(plainRecord());
    // Only what those characters used: an image just added in the editor is not in any character yet.
    const used = collectCharMediaIds(characters);
    await dropPlainImages([...before].filter((id) => !used.has(id)));
  }

  /** Sends what the server does not have yet, one version at a time. A change made meanwhile goes in the next round. */
  function pushPlain(): Promise<void> {
    plainPushAgain = true;
    plainPushing ??= (async () => {
      try {
        while (plainPushAgain) {
          plainPushAgain = false;
          await sendPlain();
        }
      } catch { /* stays on this device, and goes with the next change or visit */ } finally {
        plainPushing = null;
        emit();
      }
    })();
    return plainPushing;
  }

  async function sendPlain(): Promise<void> {
    for (let tries = 0; tries < 4; tries++) {
      // Taken between two changes, never in the middle of one. Sending does not hold up the next change.
      const mine = await serialize(async () => (localPlainMode && !sessionKey && remoteEnabled && plainPending() ? plainRecord() : null));
      if (!mine) return;
      const missing = mine.mediaIndex.length ? await api.missingPlainCharMedia(mine.mediaIndex.map((m) => m.id)) : [];
      const mediaIndex: PlainCharRecord['mediaIndex'] = [];
      for (const m of mine.mediaIndex) {
        if (missing.includes(m.id)) {
          // An image this device no longer has must not keep the characters off the server.
          const bytes = await localStore.getBlob(`plain/${m.id}`);
          if (!bytes) continue;
          if (!(await api.putPlainCharMedia(m.id, m.type, bytes))) return;
        }
        mediaIndex.push(m);
      }
      const base = mine.synced?.at ?? null;
      const r = await api.putPlainCharacters({ characters: mine.characters, mediaIndex, updatedAt: mine.updatedAt, base });
      if (!r.ok && r.theirs === undefined) return;
      await serialize(async () => {
        // Locked meanwhile, or already brought in line with a newer server copy.
        if (!localPlainMode || sessionKey || (plainSynced?.at ?? null) !== base) return;
        if (!r.ok) await takeIn(r.theirs ?? null);
        else {
          plainSynced = { at: mine.updatedAt, seen: Object.fromEntries(mine.characters.map((c) => [c.id, c.updatedAt])) };
          // Unless another tab of this browser stored its own version since.
          if ((await localStore.getPlain?.())?.updatedAt === plainUpdatedAt) await localStore.putPlain?.(plainRecord());
        }
        emit();
      });
    }
  }

  async function persistAll(): Promise<void> {
    const usedIds = collectCharMediaIds(characters);
    if (localPlainMode && !sessionKey) {
      const obsoleteIds = [...plainMedia.keys()].filter((oldId) => !usedIds.has(oldId));
      const was = plainUpdatedAt;
      plainUpdatedAt = Math.max(now(), (was ?? 0) + 1);
      // Commit metadata FIRST so a failed write never destroys blobs referenced by the previous snapshot.
      try { await localStore.putPlain?.(plainRecord()); } catch (e) { plainUpdatedAt = was; throw e; }
      await dropPlainImages(obsoleteIds);
      emit();
      if (remoteEnabled) void pushPlain();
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
    encryptedPushRunning = run().finally(() => {
      encryptedPushRunning = null;
      emit();
    });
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
          const remEnv = remParsed.envelope, remText = res.json.envelope, remAt = res.json.updatedAt;
          const rem = await openRemote(remEnv, curKey);
          const remChars = parseCharacters(rem.storyText);
          await hydrateBlobs(rem.key, rem.index);
          const merged = await serialize(async () => {
            if (sessionKey !== curKey) {
              if (!isOpen()) revokeAllUrls();
              return false;
            }
            const own = rem.key === curKey ? { characters, index: sessionIndex, ids: new Map<string, string>() } : await resealFor(rem.key, rem.index);
            const byId = new Map(remChars.map((c): [string, LibraryCharacter] => [c.id, c]));
            const mine = own.characters.filter((c) => c.updatedAt > (byId.get(c.id)?.updatedAt ?? -1));
            for (const c of mine) byId.set(c.id, c);
            const all = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
            const mergedIndex: MediaIndex = new Map([...rem.index, ...own.index]);
            const used = collectCharMediaIds(all);
            for (const mid of [...mergedIndex.keys()]) if (!used.has(mid)) mergedIndex.delete(mid);
            let next = remEnv, serializedNext = remText;
            // With nothing new here, the server's copy is taken as it is.
            if (mine.length) {
              const meta = { id: CHAR_LIBRARY_ID, title: CHAR_LIBRARY_TITLE, createdAt: remEnv.story.createdAt, updatedAt: Math.max(now(), remEnv.story.updatedAt + 1) };
              next = await updateVault(remEnv, rem.key, meta, JSON.stringify({ version: 1, characters: all }), mergedIndex, { verifiedKey: true });
              serializedNext = serializeEnvelope(next);
            }
            await localStore.putEnvelope(serializedNext, next.story.updatedAt);
            writeBase(remAt);
            for (const old of own.ids.keys()) await localStore.deleteBlob(old).catch(() => undefined);
            // Locked meanwhile: it is all stored, and nothing may come back into memory.
            if (sessionKey !== curKey) return false;
            for (const [old, id] of own.ids) {
              const item = plainMedia.get(old), url = objectUrls.get(old);
              plainMedia.delete(old);
              objectUrls.delete(old);
              if (item) plainMedia.set(id, item);
              if (url) objectUrls.set(id, url);
            }
            characters = all;
            sessionKey = rem.key;
            sessionEnv = next;
            sessionIndex = mergedIndex;
            emit();
            return mine.length > 0;
          });
          if (!merged) return;
          continue;
        }
        if (res.status === 412 && res.json.envelope === undefined && readBase() !== null) {
          // The server lost its copy, for example with a new data folder. This one starts it again.
          writeBase(null);
          continue;
        }
        return;
      }
    } catch { /* offline: stays sealed locally */ }
  }

  /** Opens the server's library. One started on this device before the server could be asked has a key of its own. */
  async function openRemote(env: VaultEnvelopeV2, key: CryptoKey): Promise<{ key: CryptoKey; storyText: string; index: MediaIndex }> {
    try { return { ...(await openVaultWithKey(env, key, false)), key }; } catch (e) {
      const secret = mv.getPresetSecret('characterLibrary');
      if (!secret) throw e;
      return unlockVault(env, secret, 'password');
    }
  }

  /** This device's characters with their images sealed under the key of the server's library. An image the server does not know gets a new id, because one it has seen never changes. */
  async function resealFor(key: CryptoKey, known: MediaIndex): Promise<{ characters: LibraryCharacter[]; index: MediaIndex; ids: Map<string, string> }> {
    const index: MediaIndex = new Map(), ids = new Map<string, string>();
    let text = JSON.stringify({ characters });
    for (const [old, meta] of sessionIndex) {
      const item = plainMedia.get(old);
      if (!item) continue;
      const id = known.has(old) ? old : newMediaId(known);
      await localStore.putBlob(id, await sealMediaBlob(key, CHAR_LIBRARY_ID, { id, type: item.type, bytes: item.bytes }));
      index.set(id, meta);
      if (id === old) continue;
      ids.set(old, id);
      text = text.replaceAll(`"${old}"`, `"${id}"`);
    }
    return { characters: parseCharacters(text), index, ids };
  }

  /** Reads the library without a password: this device's copy, brought in line with the server's. */
  async function readPlain(): Promise<void> {
    const got = remoteEnabled ? await api.getPlainCharacters() : null;
    const saved = await localStore.getPlain?.();
    revokeAllUrls();
    characters = saved ? parseCharacters(JSON.stringify({ characters: saved.characters })) : [];
    // Dated 0 until something is in it: an empty library on a new device must never pass for newer than the server's.
    plainUpdatedAt = saved?.updatedAt ?? 0;
    plainSynced = saved?.synced;
    if (got?.ok) await takeIn(got.data);
    else await loadPlainImages();
  }

  async function enableLocalInner(): Promise<boolean> {
    if (mv.getSnapshot().unlocked) return ensureUnlockedInner(remoteEnabled);
    if (localPlainMode && !remoteEnabled) return true;
    busy = true;
    error = null;
    emit();
    try {
      await readPlain();
      localPlainMode = true;
      busy = false;
      if (remoteEnabled) void pushPlain();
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
    if (leaving) return isOpen();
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
      if (remoteOn && (!wasRemote || sessionEnv.story.updatedAt !== readBase())) void scheduleEncryptedPush();
      return true;
    }
    localPlainMode = false;
    plainUpdatedAt = null;
    plainSynced = undefined;
    busy = true;
    error = null;
    emit();
    try {
      let secret = mv.getPresetSecret('characterLibrary');
      let localRec = await localStore.getEnvelope();
      // Changes the server never confirmed are merged with its copy once this one is open, never replaced by it.
      const unsent = localRec !== null && localRec.updatedAt !== readBase();
      if (remoteOn && (!unsent || !secret)) {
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
          } else if (got.status === 200 && got.json.envelope === null && !secret && !mv.hasConflictBackup()) {
            // Another device disabled the vault this copy belonged to, after saving its characters without a password.
            localRec = null;
          }
        } catch { /* offline */ }
      }

      if (localRec) {
        if (!secret) {
          busy = false;
          error = LIBRARY_OF_ANOTHER_VAULT;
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
        if (remoteOn && unsent) void scheduleEncryptedPush();
        emit();
        return true;
      }

      const myGen = unlockGen;
      // The first encrypted library starts with everything saved without a password, also what only the server has.
      await readPlain();
      secret = secret ?? generateStorySecret();
      const ts = now();
      const created = await createVault(
        { id: CHAR_LIBRARY_ID, title: CHAR_LIBRARY_TITLE, createdAt: ts, updatedAt: ts },
        JSON.stringify({ version: 1, characters: [] }),
        [],
        secret,
        false,
      );
      if (unlockGen !== myGen || !mv.getSnapshot().unlocked) { lockInner(); return false; }
      await mv.putPresetSecret('characterLibrary', secret);
      const serialized = serializeEnvelope(created.envelope);
      await localStore.putEnvelope(serialized, ts);
      revokeAllUrls();
      sessionKey = created.key;
      sessionEnv = created.envelope;
      sessionIndex = new Map();
      characters = [];
      plainUpdatedAt = null;
      plainSynced = undefined;
      // Migrate any existing plain characters FIRST, then upload only the final populated envelope (avoiding an empty envelope race).
      const beforeEnv = sessionEnv;
      await migratePlainIntoEncrypted();
      busy = false;
      if (remoteOn && sessionEnv === beforeEnv) void scheduleEncryptedPush();
      emit();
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
    plainSynced = undefined;
    characters = [];
    revokeAllUrls();
    busy = false;
    error = null;
    emit();
  }

  mv.subscribe(() => {
    if (!mv.getSnapshot().unlocked) {
      unlockGen++;
      leaving = false;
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

  const mediaFull = (): boolean => (sessionKey ? sessionIndex.size : plainMedia.size) >= MAX_MEDIA_COUNT_V2;

  /** The wanted name, with a number when another character has it: two people called Alice stay two. */
  function freeName(wanted: string): string {
    const name = wanted.trim().slice(0, 120);
    const taken = new Set(characters.map((c) => c.name.trim().toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    const base = name.replace(/ \(\d+\)$/, '').slice(0, 112);
    let n = 2;
    while (taken.has(`${base} (${n})`.toLowerCase())) n++;
    return `${base} (${n})`;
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

    async leaveVault(remoteOn = remoteEnabled) {
      if (!mv.getPresetSecret('characterLibrary')) return;
      if (!await serialize(() => ensureUnlockedInner(remoteOn))) throw new Error(`Your Character Library could not be opened, so it cannot be kept. ${error ?? ''}`.trim());
      // Another device may have added characters since this one last asked.
      if (remoteOn) await scheduleEncryptedPush();
      const base = readBase();
      if (remoteOn && (base === null || sessionEnv?.story.updatedAt !== base)) throw new Error(NO_SERVER);
      await serialize(async () => {
        if (!sessionKey || !sessionEnv) throw new Error('The Master Vault was locked. Unlock it and try again.');
        for (const id of collectCharMediaIds(characters)) {
          const image = plainMedia.get(id);
          if (image) await localStore.putBlob(`plain/${id}`, image.bytes);
        }
        const updatedAt = Math.max(now(), sessionEnv.story.updatedAt);
        await localStore.putPlain?.({ ...plainRecord(), updatedAt, synced: undefined });
        leaving = true;
        sessionKey = null;
        sessionEnv = null;
        sessionIndex = new Map();
        localPlainMode = true;
        plainUpdatedAt = updatedAt;
        plainSynced = undefined;
        emit();
      });
      if (remoteOn && base !== null) {
        await pushPlain();
        const removed = plainPending() ? { status: 0 } : await remote.deleteEnvelope(base).catch(() => ({ status: 0 }));
        if (removed.status !== 200) {
          // Both copies are still here. The encrypted one takes in what the other has.
          leaving = false;
          await serialize(async () => { lockInner(); await ensureUnlockedInner(remoteOn); });
          throw new Error(removed.status === 412 ? 'Your characters changed on another device meanwhile. Try again.' : NO_SERVER);
        }
      }
      await localStore.clearEnvelope();
      writeBase(null);
    },

    startOver(remoteOn = remoteEnabled) {
      return serialize(async () => {
        if (!mv.getSnapshot().unlocked || mv.getPresetSecret('characterLibrary')) return isOpen();
        if (remoteOn) {
          const there = await remote.getEnvelope().catch(() => ({ status: 0, json: {} as Record<string, unknown> }));
          const at = there.json.updatedAt;
          const removed = there.status === 200 && typeof at === 'number' ? await remote.deleteEnvelope(at).catch(() => ({ status: 0 })) : there;
          if (removed.status !== 200) throw new Error('Your server did not answer, so nothing was changed. Try again when you are connected.');
        }
        await localStore.clearEnvelope();
        writeBase(null);
        return ensureUnlockedInner(remoteOn);
      });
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
        if (idx < 0 && characters.length >= MAX_LIBRARY_CHARACTERS) throw new Error(LIBRARY_FULL);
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
        let images = 0;
        const numbered: string[] = [];
        const left: string[] = [];
        const allow = onlyIds ? new Set(onlyIds) : null;
        const keep = async (mediaId: string): Promise<string | undefined> => {
          const raw = await resolveMedia(mediaId);
          const stored = raw && await storeBytes(raw.bytes);
          if (stored?.ok) return stored.id;
          images++;
          return undefined;
        };
        for (const c of story.cast) {
          if (allow && !allow.has(c.id)) continue;
          if (!c.name.trim()) continue;
          const namesakes = characters.filter((x) => plainName(x.name) === plainName(c.name));
          const same = namesakes.find((x) => holdsProfile(x, c));
          // One with a name and nothing else yet is filled in.
          const existing = same ?? namesakes.find((x) => !x.context && libraryTexts(x).every((t) => !t));
          if (!existing && characters.length >= MAX_LIBRARY_CHARACTERS) { left.push(c.name.trim()); continue; }
          const cover = existing?.cover ?? (c.portrait ? await keep(c.portrait) : undefined);
          const fgs: CharacterMediaSlot[] = existing ? [...existing.foregrounds] : [];
          for (const fg of story.foregrounds) {
            if (!fg.media || !fg.character || fg.character.trim().toLowerCase() !== c.name.trim().toLowerCase()) continue;
            if (fgs.some((x) => x.label.toLowerCase() === fg.label.toLowerCase())) continue;
            const media = await keep(fg.media);
            if (media) fgs.push({ label: fg.label, media });
          }
          const sheet = story.sheets?.list.find((sh) => sh.castId === c.id)
            ?? story.sheets?.list.find((sh) => !sh.castId && sh.name.trim().toLowerCase() === c.name.trim().toLowerCase());
          const profile = {
            role: c.role,
            appearance: c.appearance,
            personality: c.personality,
            description: c.notes,
            ...(c.context ? { context: structuredClone(c.context) } : {}),
          };
          const ts = now();
          if (existing) {
            const newSheet = !existing.sheet && sheet?.text.trim() && !(existing.context && c.context?.mode === 'dormant') ? reusableSheet(sheet) : undefined;
            if (same && !newSheet && cover === existing.cover && fgs.length === existing.foregrounds.length) continue;
            const merged: LibraryCharacter = {
              ...existing,
              ...(same ? {} : { ...profile, summary: existing.summary || libraryBlurb(c) }),
              ...newSheet,
              ...(cover ? { cover } : {}),
              foregrounds: fgs,
              updatedAt: ts,
            };
            characters = characters.map((x) => (x.id === existing.id ? merged : x));
            updated++;
          } else {
            const name = freeName(c.name);
            if (name !== c.name.trim().slice(0, 120)) numbered.push(name);
            characters = [
              newLibraryCharacter({
                name,
                summary: libraryBlurb(c),
                ...profile,
                ...(sheet?.text.trim() ? reusableSheet(sheet) : {}),
                isPersona: c.isPlayer,
                hue: c.hue,
                ...(cover ? { cover } : {}),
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
        const notes: string[] = [];
        if (numbered.length) notes.push(`Your Character Library has other characters with the same name, so it keeps these with a number: ${listed(numbered)}.`);
        if (left.length) notes.push(`Not saved to your Character Library, because it is full (1,000 characters): ${listed(left)}.`);
        if (images) notes.push(`${images} ${images === 1 ? 'image was' : 'images were'} not saved to your Character Library${mediaFull() ? ', because it has reached its image limit' : ''}.`);
        return { imported, updated, notes };
      });
    },

    exportPackage(id) {
      const char = characters.find((c) => c.id === id);
      if (!char) return null;
      const images = [...collectCharMediaIds([char])].flatMap((mid) => {
        const m = plainMedia.get(mid);
        return m ? [{ id: mid, ...m }] : [];
      });
      const bytes = images.reduce((n, m) => n + m.bytes.length, 0);
      // Images travel as text, which takes a third more.
      if (bytes * 4 / 3 > MAX_SAVE_BYTES - 1048576) {
        throw new Error(`“${char.name}” has ${Math.round(bytes / 1048576)} MB of images, too many for one file that can be imported again. Export it with fewer or smaller images (up to 190 MB).`);
      }
      const media: MediaExport[] = images.map((m) => ({ id: m.id, type: m.type, data: toBase64(m.bytes) }));
      const payload = JSON.stringify({ format: CHAR_PACKAGE_FORMAT, version: 1, character: char, media }, null, 2);
      const slug = char.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'character';
      return { name: `${slug}.sillynexus-character.json`, blob: new Blob([payload], { type: 'application/json' }) };
    },

    importPackage(file) {
      return serialize(async () => {
        const no = (message: string) => ({ ok: false as const, message });
        if (!isOpen()) return no('Open the Character Library before importing characters.');
        if (characters.length >= MAX_LIBRARY_CHARACTERS) return no(LIBRARY_FULL);
        try {
          const head = new Uint8Array(await file.slice(0, 8).arrayBuffer());
          if (isPng(head)) {
            const card = file.size <= MAX_MEDIA_BYTES * 4 && readCardPng(new Uint8Array(await file.arrayBuffer()));
            return no(card ? CARD_IN_CHARACTERS : 'This picture holds no character. To use it as artwork, create a character and add it under Media.');
          }
          const isZip = head[0] === 0x50 && head[1] === 0x4b;
          const notCharacter = 'This file is not a SillyNexus character. Choose a .sillynexus-character.json file, or a .zip with a character.json and its images.';
          let rawChar: unknown;
          const mediaByKey = new Map<string, Uint8Array>();
          const zipEntryByKey = new Map<string, () => Promise<Uint8Array | null>>();

          if (isZip) {
            const zip = await openZip(file);
            const files = zip.entries.filter((e) => !e.directory);
            const holds = (name: string) => files.find((e) => e.name.split('/').pop()?.toLowerCase() === name);
            const manifest = holds('character.json');
            if (!manifest) return no(holds('story.json') ? STORY_IN_CHARACTERS : otherZip(files.map((e) => e.name)) ?? 'This ZIP holds no character: there is no character.json in it.');
            if (manifest.size > MAX_IMPORT_BYTES) return no('The character.json in this ZIP is larger than 64 MB. Keep the images as separate files in the ZIP.');
            const baseDir = manifest.name.includes('/') ? manifest.name.slice(0, manifest.name.lastIndexOf('/') + 1) : '';
            let doc: unknown;
            try { doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await zip.read(manifest))); } catch (e) {
              if (e instanceof ZipError) throw e;
              return no('The character.json in this ZIP is damaged: it is not valid JSON text.');
            }
            rawChar = isObj(doc) && isObj(doc.character) ? doc.character : doc;
            // Index ZIP entries lazily (NFC-normalized & path-validated) instead of eagerly decompressing up to 1 GB into RAM.
            for (const e of files) {
              if (e === manifest) continue;
              const rel = (baseDir && e.name.startsWith(baseDir) ? e.name.slice(baseDir.length) : e.name).normalize('NFC');
              if (pathProblem(rel)) continue;
              zipEntryByKey.set(rel, async () => (e.size > MAX_MEDIA_BYTES * 4 ? null : zip.read(e)));
            }
          } else {
            if (file.size > MAX_SAVE_BYTES) return no('This file is larger than 256 MB, the most a character can have.');
            const text = (await file.text()).replace(/^\uFEFF/, '');
            let doc: unknown;
            try { doc = JSON.parse(text); } catch { return no(otherText(text) ?? notCharacter); }
            if (!isObj(doc) || (doc.format !== CHAR_PACKAGE_FORMAT && !isObj(doc.character))) {
              if (parseCard(doc)) return no(CARD_IN_CHARACTERS);
              const story = isObj(doc) && (doc.format === 'sillynexus.story' || doc.format === 'sillynexus.save');
              return no(story ? STORY_IN_CHARACTERS : otherJson(doc) ?? notCharacter);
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
            return no('The character in this file has no name. Add a "name" to it and try again.');
          }
          let images = 0;
          const mapped = new Map<string, string>();
          const importRef = async (ref: unknown): Promise<string | undefined> => {
            if (typeof ref !== 'string' || !ref.trim()) return undefined;
            const normRef = ref.normalize('NFC');
            if (mapped.has(normRef)) return mapped.get(normRef);
            const loader = zipEntryByKey.get(normRef) ?? zipEntryByKey.get(ref);
            const bytes = mediaByKey.get(ref) ?? mediaByKey.get(normRef) ?? await loader?.();
            const stored = bytes && await storeBytes(bytes);
            if (!stored?.ok) { images++; return undefined; }
            mapped.set(normRef, stored.id);
            return stored.id;
          };
          const importSlots = async (list: unknown): Promise<CharacterMediaSlot[]> => {
            if (!Array.isArray(list)) return [];
            const out: CharacterMediaSlot[] = [];
            for (const x of list) {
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
          const wanted = rawChar.name.trim().slice(0, 120);
          const character = newLibraryCharacter({
            name: freeName(wanted),
            summary: str(rawChar.summary),
            role: str(rawChar.role),
            appearance: str(rawChar.appearance),
            personality: str(rawChar.personality),
            notes: str(rawChar.notes),
            description: str(rawChar.description),
            ...parseCharacterOptions(rawChar),
            ...(typeof rawChar.sheet === 'string' && rawChar.sheet.trim() ? { sheet: rawChar.sheet.trim() } : {}),
            language: str(rawChar.language) || 'English',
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
          const notes: string[] = [];
          if (character.name !== wanted) notes.push(`Your library has another ${wanted}, so this one is called ${character.name}.`);
          if (images) notes.push(`${images} of its images could not be saved${mediaFull() ? ': your Character Library has reached its image limit' : ''}.`);
          return { ok: true as const, character, notes };
        } catch (e) {
          return no(e instanceof ZipError ? `This ZIP cannot be read: ${e.message}`
            : 'The character could not be imported. Check that the file still opens and that this browser has free space, then try again.');
        }
      });
    },

    async sync() {
      // Waits for what is running, and then sends without holding up the next change.
      await serialize(async () => undefined);
      if (!remoteEnabled) return;
      if (sessionEnv) await scheduleEncryptedPush();
      else if (localPlainMode) await pushPlain();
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

/**
 * Copies the cast of imported stories, with its images, into the Character Library: how many were added or completed, and what to
 * tell the player about the rest. Throws when the library cannot be opened.
 */
export async function castToLibrary(stories: readonly Story[], media: readonly MediaExport[]): Promise<{ count: number; notes: string[] }> {
  if (!await characterLibrary.ensureUnlocked()) throw new Error('The Character Library could not be opened.');
  const byId = new Map(media.map((m) => [m.id, m]));
  let count = 0;
  const notes: string[] = [];
  for (const story of stories) {
    const r = await characterLibrary.importCastFromStory(story, async (id) => {
      const m = byId.get(id);
      const bytes = m && fromBase64(m.data);
      return bytes ? { type: m.type, bytes } : null;
    });
    count += r.imported + r.updated;
    notes.push(...r.notes);
  }
  return { count, notes };
}
