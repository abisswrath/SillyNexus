import { lstat, readdir, readFile, rmdir, unlink, utimes } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import {
  MAX_MEDIA_COUNT_V2,
  MAX_MEDIA_ITEM_BYTES,
  MAX_MEDIA_TOTAL_BYTES_V2,
  MAX_ENVELOPE_V2_BYTES,
  MEDIA_BLOB_OVERHEAD,
  MEDIA_ID_RE,
  VAULT_FORMAT,
  isMediaBlob,
  parseEnvelope,
} from '../src/core/vaultEnvelope.ts';
import type { VaultEnvelope } from '../src/core/vaultEnvelope.ts';
import { atomicWriteFile, safeReadText } from './fsStore.ts';

export const STORY_ID = /^[\w-]{1,64}$/;
export const DEFAULT_MAX_STORY_BYTES = 50 * 1024 * 1024;
export const MAX_MEDIA_BLOB_BYTES = MEDIA_BLOB_OVERHEAD + MAX_MEDIA_ITEM_BYTES;
/** Unreferenced blobs younger than this are kept: a client uploads blobs before the story write that references them. */
export const MEDIA_GRACE_MS = 10 * 60 * 1000;
const MEDIA_FILE = /^([0-9a-f]{32})\.bin$/;
const MEDIA_TMP = /^[0-9a-f]{32}\.bin\.[0-9a-f]{12}\.tmp$/;
const SAVE_FORMAT = 'sillynexus.save';

export interface StoryMeta {
  id: string;
  title: string;
  updatedAt: number;
  encrypted: boolean;
}

export interface ConflictInfo {
  kept: 'incoming' | 'server';
  copy: string;
}

export type PutResult =
  | { ok: true; updatedAt: number; conflict?: ConflictInfo }
  | { ok: false; status: number; code: string; message: string; missing?: string[] };

export type DeleteResult = { ok: true } | { ok: false; status: number; code: string; message: string };

export type ConflictPutResult = { ok: true; revision: string } | { ok: false; status: number; code: string; message: string; missing?: string[] };

type Fail = { ok: false; status: number; code: string; message: string };
export type MediaPutResult = { ok: true; created: boolean } | Fail;
export type MediaGetResult = { ok: true; bytes: Buffer } | Fail;
export type MediaMissingResult = { ok: true; missing: string[] } | Fail;

const CONFLICT_NAME = /^([\w-]{1,64})\.conflict-\d+(?:-\d+)?\.json$/;
const TOMBSTONE_NAME = /^([\w-]{1,64})\.deleted\.json$/;
/** Content-free record that a sealed story was deleted, so other devices delete their unchanged copy instead of re-uploading it. */
export interface Tombstone { id: string; at: number }
export const revisionOf = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** Classifies stored text as a sealed vault or a legacy save for this story id; anything else is null (left untouched). */
function classify(text: string, id: string): StoryMeta | null {
  const p = parseEnvelope(text);
  if (p.ok) return p.envelope.story.id === id ? { id, title: p.envelope.story.title, updatedAt: p.envelope.story.updatedAt, encrypted: true } : null;
  try {
    return metaOf(JSON.parse(text), id);
  } catch {
    return null;
  }
}

export const validId = (id: string): boolean => STORY_ID.test(id);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function metaOf(doc: unknown, id: string): StoryMeta | null {
  if (!isObj(doc) || doc.format !== SAVE_FORMAT || (doc.version !== 1 && doc.version !== 2 && doc.version !== 3)) return null;
  if (!Array.isArray(doc.stories) || doc.stories.length !== 1) return null;
  const s = doc.stories[0];
  if (!isObj(s) || s.id !== id) return null;
  const u = s.updatedAt;
  if (typeof u !== 'number' || !Number.isFinite(u) || u < 0) return null;
  if (doc.media !== undefined && !Array.isArray(doc.media)) return null;
  return { id, title: typeof s.title === 'string' ? s.title.slice(0, 200) : 'Untitled story', updatedAt: u, encrypted: false };
}

/** One JSON file per story (the export format). Writes are atomic (temp file + rename) and serialized per story. */
export class LibraryStore {
  readonly dir: string;
  readonly maxBytes: number;
  private secrets: string[];
  private index: Map<string, StoryMeta> | null = null;
  private loadPromise: Promise<Map<string, StoryMeta>> | null = null;
  private readonly locks = new Map<string, Promise<unknown>>();
  private readonly maxMediaBytes: number;
  private readonly mediaGraceMs: number;

  constructor(dir: string, maxBytes = DEFAULT_MAX_STORY_BYTES, secrets: (string | undefined)[] = [], opts: { maxMediaBytes?: number; mediaGraceMs?: number } = {}) {
    this.dir = resolve(dir);
    this.maxBytes = maxBytes;
    this.secrets = secrets.filter((s): s is string => !!s && s.length >= 4);
    this.maxMediaBytes = opts.maxMediaBytes ?? MAX_MEDIA_TOTAL_BYTES_V2;
    this.mediaGraceMs = opts.mediaGraceMs ?? MEDIA_GRACE_MS;
  }

  /** Adds a secret (e.g. a key saved at runtime) that stored stories must never contain. */
  addSecret(s: string): void {
    if (s.length >= 4 && !this.secrets.includes(s)) this.secrets.push(s);
  }

  private file(id: string): string {
    return join(this.dir, `${id}.json`);
  }

  private async lock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const key = id.toLowerCase();
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.locks.set(key, tail);
    try {
      return await next;
    } finally {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    }
  }

  private async atomicWrite(path: string, data: string | Uint8Array): Promise<void> {
    await atomicWriteFile(path, data);
  }

  private load(): Promise<Map<string, StoryMeta>> {
    if (this.index) return Promise.resolve(this.index);
    if (this.loadPromise) return this.loadPromise;
    this.loadPromise = (async () => {
      const idx = new Map<string, StoryMeta>();
      let names: string[] = [];
      try {
        names = await readdir(this.dir);
      } catch {
        names = [];
      }
      for (const n of names) {
        const m = /^([\w-]{1,64})\.json$/.exec(n);
        if (!m?.[1]) continue;
        try {
          const text = await safeReadText(join(this.dir, n), this.maxBytes);
          if (text === null) continue;
          const meta = classify(text, m[1]);
          if (meta) idx.set(meta.id, meta);
        } catch {
          /* unreadable files are left untouched and not listed */
        }
      }
      this.index = idx;
      return idx;
    })().finally(() => { this.loadPromise = null; });
    return this.loadPromise;
  }

  async list(): Promise<{ stories: StoryMeta[]; conflicts: string[]; readableConflicts: string[]; deleted: Tombstone[] }> {
    const idx = await this.load();
    let names: string[] = [];
    try {
      names = await readdir(this.dir);
    } catch {
      names = [];
    }
    const conflicts = names.filter((n) => CONFLICT_NAME.test(n)).sort();
    const readableConflicts: string[] = [];
    for (const n of conflicts) {
      const f = await this.readConflict(n);
      if (f.ok && f.kind === 'legacy') readableConflicts.push(n);
    }
    const deleted: Tombstone[] = [];
    for (const n of names) {
      const m = TOMBSTONE_NAME.exec(n);
      if (!m?.[1] || idx.has(m[1])) continue;
      try {
        const t = JSON.parse(await readFile(join(this.dir, n), 'utf8')) as { id?: unknown; deletedAt?: unknown };
        if (t.id === m[1] && typeof t.deletedAt === 'number' && Number.isFinite(t.deletedAt)) deleted.push({ id: m[1], at: t.deletedAt });
      } catch {
        /* unreadable tombstones are ignored */
      }
    }
    deleted.sort((a, b) => a.id.localeCompare(b.id));
    return { stories: [...idx.values()].sort((a, b) => b.updatedAt - a.updatedAt), conflicts, readableConflicts, deleted };
  }

  private tombstone(id: string): string {
    return join(this.dir, `${id}.deleted.json`);
  }

  private async clearTombstone(id: string): Promise<void> {
    await unlink(this.tombstone(id)).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== 'ENOENT') throw e;
    });
  }

  // ---------- encrypted media blobs: <id>.media/<mediaId>.bin, immutable once written ----------
  private mediaDir(id: string): string {
    return join(this.dir, `${id}.media`);
  }

  private backupFile(id: string): string {
    return join(this.dir, `${id}.v1-backup.json`);
  }

  /** Symlinks and non-directories are never followed or modified. */
  private async mediaDirState(id: string): Promise<'dir' | 'absent' | 'bad'> {
    try {
      const st = await lstat(this.mediaDir(id));
      return st.isDirectory() && !st.isSymbolicLink() ? 'dir' : 'bad';
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'bad';
    }
  }

  private async mediaFiles(id: string): Promise<Array<{ mediaId: string; size: number }>> {
    if ((await this.mediaDirState(id)) !== 'dir') return [];
    const out: Array<{ mediaId: string; size: number }> = [];
    for (const n of await readdir(this.mediaDir(id)).catch(() => [] as string[])) {
      const m = MEDIA_FILE.exec(n);
      if (!m?.[1]) continue;
      const st = await lstat(join(this.mediaDir(id), n)).catch(() => null);
      if (st?.isFile()) out.push({ mediaId: m[1], size: st.size });
    }
    return out;
  }

  private async missingFor(id: string, env: VaultEnvelope): Promise<string[]> {
    if (env.version !== 2 || env.media.length === 0) return [];
    const have = new Set((await this.mediaFiles(id)).map((f) => f.mediaId));
    return env.media.filter((m) => !have.has(m));
  }

  /** Media ids referenced by the current story file and every conflict copy of it. Throws when a candidate cannot be read, so GC never deletes on doubt. */
  private async referencedMedia(id: string): Promise<Set<string>> {
    const keep = new Set<string>();
    for (const n of await readdir(this.dir)) {
      if (n !== `${id}.json` && CONFLICT_NAME.exec(n)?.[1] !== id) continue;
      const path = join(this.dir, n);
      const st = await lstat(path).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return null;
        throw e;
      });
      if (!st?.isFile() || st.size > MAX_ENVELOPE_V2_BYTES) continue;
      const text = await readFile(path, 'utf8');
      const p = parseEnvelope(text);
      if (!p.ok && text.includes(VAULT_FORMAT)) throw new Error('Unreadable vault file; media GC aborted.');
      if (p.ok && p.envelope.version === 2) for (const m of p.envelope.media) keep.add(m);
    }
    return keep;
  }

  /** Removes blobs nothing references (older than the grace period) and stale temp files. Best effort; never throws. Call inside the story lock. */
  private async gcMedia(id: string, graceMs = this.mediaGraceMs): Promise<void> {
    try {
      if ((await this.mediaDirState(id)) !== 'dir') return;
      const keep = await this.referencedMedia(id);
      const dir = this.mediaDir(id);
      const now = Date.now();
      for (const n of await readdir(dir)) {
        const m = MEDIA_FILE.exec(n);
        if (!m && !MEDIA_TMP.test(n)) continue;
        if (m?.[1] && keep.has(m[1])) continue;
        const st = await lstat(join(dir, n)).catch(() => null);
        if (!st?.isFile() || now - st.mtimeMs < graceMs) continue;
        await unlink(join(dir, n)).catch(() => undefined);
      }
      await rmdir(dir).catch(() => undefined);
    } catch {
      /* leave everything in place */
    }
  }

  async putMedia(id: string, mediaId: string, bytes: Uint8Array): Promise<MediaPutResult> {
    if (!validId(id) || !MEDIA_ID_RE.test(mediaId)) return { ok: false, status: 400, code: 'invalid_id', message: 'Invalid story or media id.' };
    if (!isMediaBlob(bytes)) return { ok: false, status: 400, code: 'invalid_media', message: 'The body is not an encrypted media blob.' };
    return this.lock(id, async () => {
      const state = await this.mediaDirState(id);
      if (state === 'bad') return { ok: false as const, status: 500, code: 'storage_error', message: 'The media directory is not usable.' };
      const path = join(this.mediaDir(id), `${mediaId}.bin`);
      const st = await lstat(path).catch(() => null);
      if (st) {
        if (!st.isFile()) return { ok: false as const, status: 409, code: 'conflict', message: 'The media entry is not a regular file.' };
        const old = await readFile(path);
        if (old.length !== bytes.length || !old.equals(bytes)) return { ok: false as const, status: 409, code: 'media_conflict', message: 'This media id already holds different content; media is immutable.' };
        const now = new Date();
        await utimes(path, now, now).catch(() => undefined);
        return { ok: true as const, created: false };
      }
      const files = await this.mediaFiles(id);
      if (files.length >= MAX_MEDIA_COUNT_V2 || files.reduce((n, f) => n + f.size, 0) + bytes.length > this.maxMediaBytes) {
        return { ok: false as const, status: 413, code: 'media_quota', message: 'This story has reached the server media limit.' };
      }
      await this.atomicWrite(path, bytes);
      return { ok: true as const, created: true };
    });
  }

  async getMedia(id: string, mediaId: string): Promise<MediaGetResult> {
    const notFound = { ok: false as const, status: 404, code: 'not_found', message: 'No such media.' };
    if (!validId(id) || !MEDIA_ID_RE.test(mediaId)) return { ok: false, status: 400, code: 'invalid_id', message: 'Invalid story or media id.' };
    if ((await this.mediaDirState(id)) !== 'dir') return notFound;
    const path = join(this.mediaDir(id), `${mediaId}.bin`);
    try {
      const st = await lstat(path);
      if (!st.isFile() || st.size > MAX_MEDIA_BLOB_BYTES) return notFound;
      return { ok: true, bytes: await readFile(path) };
    } catch {
      return notFound;
    }
  }

  async missingMedia(id: string, ids: unknown): Promise<MediaMissingResult> {
    if (!validId(id)) return { ok: false, status: 400, code: 'invalid_id', message: 'Invalid story id.' };
    if (!Array.isArray(ids) || ids.length > MAX_MEDIA_COUNT_V2 || !ids.every((v) => typeof v === 'string' && MEDIA_ID_RE.test(v))) {
      return { ok: false, status: 400, code: 'bad_request', message: 'Body must be {"ids":[media ids]}.' };
    }
    const have = new Set((await this.mediaFiles(id)).map((f) => f.mediaId));
    return { ok: true, missing: [...new Set(ids as string[])].filter((m) => !have.has(m)) };
  }

  /** Reads a strictly named conflict file inside the library directory; symlinks, non-files and oversize files are refused. */
  private async readConflict(name: string): Promise<{ ok: true; text: string; kind: 'legacy' | 'sealed'; id: string; revision: string } | { ok: false; status: number; code: string; message: string }> {
    const m = CONFLICT_NAME.exec(name);
    const notFound = { ok: false as const, status: 404, code: 'not_found', message: 'No such conflict copy.' };
    if (!m?.[1]) return notFound;
    const path = join(this.dir, name);
    try {
      const st = await lstat(path);
      if (!st.isFile() || st.isSymbolicLink()) return notFound;
      if (st.size > this.maxBytes) return { ok: false, status: 413, code: 'payload_too_large', message: 'The conflict copy is larger than the server limit.' };
      const text = await readFile(path, 'utf8');
      const meta = classify(text, m[1]);
      if (!meta) return notFound;
      return { ok: true, text, kind: meta.encrypted ? 'sealed' : 'legacy', id: m[1], revision: revisionOf(text) };
    } catch {
      return notFound;
    }
  }

  async getConflict(name: string): Promise<{ ok: true; text: string; revision: string } | { ok: false; status: number; code: string; message: string }> {
    const m = CONFLICT_NAME.exec(name);
    if (!m?.[1]) return { ok: false, status: 400, code: 'invalid_id', message: 'Invalid conflict file name.' };
    return this.lock(m[1], async () => {
      const f = await this.readConflict(name);
      return f.ok ? { ok: true as const, text: f.text, revision: f.revision } : f;
    });
  }

  /** Replaces a readable legacy conflict copy with an encrypted envelope for the same story, only if its content revision still matches. */
  async encryptConflict(name: string, text: string, ifMatch: string | undefined): Promise<ConflictPutResult> {
    const m = CONFLICT_NAME.exec(name);
    if (!m?.[1]) return { ok: false, status: 400, code: 'invalid_id', message: 'Invalid conflict file name.' };
    const id = m[1];
    if (ifMatch === undefined) return { ok: false, status: 428, code: 'precondition_required', message: 'If-Match is required.' };
    if (Buffer.byteLength(text, 'utf8') > this.maxBytes) return { ok: false, status: 413, code: 'payload_too_large', message: 'The story is larger than the server limit.' };
    const v = this.checkEnvelope(id, text);
    if (!v.ok) return v;
    return this.lock(id, async () => {
      const f = await this.readConflict(name);
      if (!f.ok) return f;
      if (f.text === text) return { ok: true as const, revision: f.revision };
      if (f.kind !== 'legacy') return { ok: false as const, status: 409, code: 'conflict', message: 'The conflict copy is not a readable legacy copy.' };
      if (f.revision !== ifMatch) return { ok: false as const, status: 412, code: 'precondition_failed', message: 'The conflict copy changed and was not replaced.' };
      const missing = await this.missingFor(id, v.envelope);
      if (missing.length) return { ok: false as const, status: 409, code: 'media_missing', message: 'Some encrypted images have not been uploaded yet.', missing };
      await this.atomicWrite(join(this.dir, name), text);
      return { ok: true as const, revision: revisionOf(text) };
    });
  }

  async deleteConflict(name: string, ifMatch: string | undefined): Promise<DeleteResult> {
    const m = CONFLICT_NAME.exec(name);
    if (!m?.[1]) return { ok: false, status: 400, code: 'invalid_id', message: 'Invalid conflict file name.' };
    if (ifMatch === undefined) return { ok: false, status: 428, code: 'precondition_required', message: 'If-Match is required.' };
    return this.lock(m[1], async () => {
      const f = await this.readConflict(name);
      if (!f.ok) return f;
      if (f.revision !== ifMatch) return { ok: false as const, status: 412, code: 'precondition_failed', message: 'The conflict copy changed and was not deleted.' };
      await unlink(join(this.dir, name));
      await this.gcMedia(m[1] ?? '');
      return { ok: true as const };
    });
  }

  /** Shape/bounds check through the pure envelope parser. The server cannot (and does not) verify authentication tags. */
  private checkEnvelope(id: string, text: string): { ok: true; meta: StoryMeta; envelope: VaultEnvelope } | { ok: false; status: number; code: string; message: string } {
    const parsed = parseEnvelope(text);
    if (!parsed.ok) {
      if (parsed.code === 'too-large') return { ok: false, status: 413, code: 'payload_too_large', message: 'The story is larger than the server limit.' };
      let isVault = false;
      try {
        const j: unknown = JSON.parse(text);
        isVault = isObj(j) && j.format === VAULT_FORMAT;
      } catch {
        isVault = false;
      }
      if (isVault) return { ok: false, status: 400, code: 'invalid_envelope', message: parsed.message };
      return { ok: false, status: 400, code: 'encryption_required', message: 'This server only stores password-protected (encrypted) stories. Plaintext was refused.' };
    }
    const e = parsed.envelope;
    if (e.story.id !== id) return { ok: false, status: 400, code: 'bad_request', message: 'Body must be a vault holding exactly this story.' };
    const publicPart = JSON.stringify({ story: e.story, kdf: e.wraps.map((w) => w.kdf) });
    if (this.secrets.some((s) => publicPart.includes(s) || publicPart.includes(JSON.stringify(s).slice(1, -1)))) return { ok: false, status: 400, code: 'contains_secret', message: 'The story metadata contains the server API key and was not stored.' };
    return { ok: true, meta: { id, title: e.story.title, updatedAt: e.story.updatedAt, encrypted: true }, envelope: e };
  }

  async get(id: string): Promise<string | null> {
    if (!validId(id)) return null;
    const idx = await this.load();
    if (!idx.has(id)) return null;
    return this.lock(id, () => safeReadText(this.file(id), this.maxBytes));
  }

  /** Stores a story. `base` is the server updatedAt the client last saw; a mismatch is a concurrent edit (last writer by updatedAt wins, the loser is kept as a conflict copy). */
  async put(id: string, text: string, base: number | undefined, opts: { migrate?: boolean } = {}): Promise<PutResult> {
    if (!validId(id)) return { ok: false, status: 400, code: 'invalid_id', message: 'Invalid story id.' };
    if (Buffer.byteLength(text, 'utf8') > this.maxBytes) return { ok: false, status: 413, code: 'payload_too_large', message: 'The story is larger than the server limit.' };
    const v = this.checkEnvelope(id, text);
    if (!v.ok) return v;
    const meta = v.meta;
    const clean = text;

    return this.lock(id, async () => {
      const idx = await this.load();
      const cur = idx.get(id);
      const missing = await this.missingFor(id, v.envelope);
      if (missing.length) return { ok: false as const, status: 409, code: 'media_missing', message: 'Some encrypted images have not been uploaded yet.', missing };
      if (cur && !cur.encrypted) {
        if (!opts.migrate) return { ok: false as const, status: 409, code: 'migration_required', message: 'A readable legacy copy exists on the server; explicit migration is required.' };
        if (base !== cur.updatedAt) return { ok: false as const, status: 409, code: 'conflict', message: 'The legacy story changed on the server; nothing was replaced.' };
        await this.atomicWrite(this.file(id), clean);
        idx.set(id, meta);
        await this.clearTombstone(id);
        await this.gcMedia(id);
        return { ok: true as const, updatedAt: meta.updatedAt };
      }
      let old: string | null = null;
      if (cur) {
        old = await readFile(this.file(id), 'utf8').catch(() => null);
        if (old === clean) return { ok: true as const, updatedAt: cur.updatedAt };
      }
      // Equal timestamps cannot prove the same edit (every client re-encryption advances updatedAt), so a tie with
      // different bytes is kept as a conflict copy; byte-identical retries returned above.
      const conflict = !!cur && (cur.updatedAt === meta.updatedAt || base !== cur.updatedAt);
      if (!conflict || !cur) {
        await this.keepV1Backup(id, old, v.envelope);
        await this.atomicWrite(this.file(id), clean);
        idx.set(id, meta);
        await this.clearTombstone(id);
        await this.gcMedia(id);
        return { ok: true as const, updatedAt: meta.updatedAt };
      }
      const copy = await this.freeConflictName(id);
      if (meta.updatedAt >= cur.updatedAt) {
        const prev = old ?? (await readFile(this.file(id), 'utf8'));
        await this.atomicWrite(join(this.dir, copy), prev);
        await this.keepV1Backup(id, prev, v.envelope);
        await this.atomicWrite(this.file(id), clean);
        idx.set(id, meta);
        await this.clearTombstone(id);
        await this.gcMedia(id);
        return { ok: true as const, updatedAt: meta.updatedAt, conflict: { kept: 'incoming' as const, copy } };
      }
      await this.atomicWrite(join(this.dir, copy), clean);
      return { ok: true as const, updatedAt: cur.updatedAt, conflict: { kept: 'server' as const, copy } };
    });
  }

  /** The first time a v2 story replaces a v1 file, keep the encrypted v1 text beside it (never listed, never overwritten). */
  private async keepV1Backup(id: string, prev: string | null, next: VaultEnvelope): Promise<void> {
    if (prev === null || next.version !== 2) return;
    const p = parseEnvelope(prev);
    if (!p.ok || p.envelope.version !== 1) return;
    const path = this.backupFile(id);
    if (await lstat(path).then(() => true, () => false)) return;
    await this.atomicWrite(path, prev);
  }

  private async freeConflictName(id: string): Promise<string> {
    const names = new Set(await readdir(this.dir).catch(() => [] as string[]));
    const ts = Date.now();
    let name = `${id}.conflict-${ts}.json`;
    for (let i = 1; names.has(name); i++) name = `${id}.conflict-${ts}-${i}.json`;
    return name;
  }

  /** Deletes a story. If it changed on the server since `base`, nothing is deleted (409). */
  async delete(id: string, base: number | undefined): Promise<DeleteResult> {
    if (!validId(id)) return { ok: false, status: 400, code: 'invalid_id', message: 'Invalid story id.' };
    return this.lock(id, async () => {
      const idx = await this.load();
      const cur = idx.get(id);
      if (!cur) return { ok: true as const };
      if (base !== undefined && base !== cur.updatedAt) {
        return { ok: false as const, status: 409, code: 'conflict', message: 'The story changed on another device and was not deleted.' };
      }
      await unlink(this.file(id)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
      idx.delete(id);
      if (cur.encrypted) await this.atomicWrite(this.tombstone(id), JSON.stringify({ id, deletedAt: Date.now() }));
      await unlink(this.backupFile(id)).catch(() => undefined);
      await this.gcMedia(id, 0);
      return { ok: true as const };
    });
  }
}
