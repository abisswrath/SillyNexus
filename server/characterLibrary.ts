/**
 * Encrypted Character Library server store (`/api/character-library` & `/api/character-library/media/:mediaId`).
 * Stores strictly opaque v2 vault ciphertext and encrypted SNM1 media blobs in `<dataDir>/character-library/`,
 * completely isolated from the story library listing.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lstat, readdir, readFile, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import {
  isMediaBlob,
  MAX_ENVELOPE_V2_BYTES,
  MAX_MEDIA_COUNT_V2,
  MAX_MEDIA_ITEM_BYTES,
  MAX_MEDIA_TOTAL_BYTES_V2,
  MEDIA_BLOB_OVERHEAD,
  MEDIA_ID_RE,
  parseEnvelope,
  type VaultEnvelopeV2,
} from '../src/core/vaultEnvelope.ts';
import { sniffImage } from '../src/core/media.ts';
import { atomicWriteFile, safeReadBuffer } from './fsStore.ts';

export const CHAR_LIBRARY_ID = 'character-library';
export const CHAR_LIBRARY_TITLE = 'Character library';
const MAX_BLOB = MEDIA_BLOB_OVERHEAD + MAX_MEDIA_ITEM_BYTES;
const ENVELOPE_FILE = 'current.json';
const MEDIA_BIN_RE = /^([0-9a-f]{32})\.bin$/;
const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

export interface CharLibraryKit {
  dataDir: string;
  send(res: ServerResponse, status: number, body: unknown): void;
  fail(res: ServerResponse, status: number, code: string, message: string, extra?: Record<string, unknown>): void;
  readAllowed(req: IncomingMessage): boolean;
  originAllowed(req: IncomingMessage): boolean;
  readBody(req: IncomingMessage, max: number): Promise<string | null>;
}

let chain: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
};

async function readBuffer(req: IncomingMessage, max: number): Promise<Buffer | null> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > max) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) return null;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks);
}

async function atomicWrite(dir: string, name: string, data: string | Buffer): Promise<void> {
  await atomicWriteFile(join(dir, name), data);
}

function validEnvelope(text: string): VaultEnvelopeV2 | null {
  const p = parseEnvelope(text);
  if (!p.ok || p.envelope.version !== 2) return null;
  if (p.envelope.story.id !== CHAR_LIBRARY_ID || p.envelope.story.title !== CHAR_LIBRARY_TITLE) return null;
  return p.envelope;
}

const CHAR_MEDIA_GRACE_MS = 10 * 60 * 1000;

async function readCurrent(dir: string): Promise<{ ok: true; data: { envelope: string; parsed: VaultEnvelopeV2 } | null } | { ok: false; message: string }> {
  const p = join(dir, ENVELOPE_FILE);
  try {
    const st = await lstat(p);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_ENVELOPE_V2_BYTES) return { ok: false, message: 'Stored character library file is invalid.' };
    const text = await readFile(p, 'utf8');
    const parsed = validEnvelope(text);
    return parsed ? { ok: true, data: { envelope: text, parsed } } : { ok: false, message: 'Stored character library envelope is damaged.' };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { ok: true, data: null };
    return { ok: false, message: 'Could not read the stored character library.' };
  }
}

async function charMediaUsage(mdir: string): Promise<{ ids: Map<string, number>; totalBytes: number; bad: boolean }> {
  const ids = new Map<string, number>();
  let totalBytes = 0;
  try {
    const st = await lstat(mdir);
    if (!st.isDirectory() || st.isSymbolicLink()) return { ids, totalBytes, bad: true };
    for (const f of await readdir(mdir)) {
      const m = /^([0-9a-f]{32})\.bin$/.exec(f);
      if (!m?.[1]) continue;
      const fst = await lstat(join(mdir, f)).catch(() => null);
      if (!fst || !fst.isFile() || fst.isSymbolicLink()) continue;
      ids.set(m[1], fst.size);
      totalBytes += fst.size;
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return { ids, totalBytes, bad: true };
  }
  return { ids, totalBytes, bad: false };
}

async function sweepUnusedCharMedia(mdir: string, keep: Set<string>, recentToo = false): Promise<void> {
  const nowMs = Date.now();
  try {
    const dirSt = await lstat(mdir);
    if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) return;
    for (const f of await readdir(mdir)) {
      const m = MEDIA_BIN_RE.exec(f);
      if (!m?.[1] || keep.has(m[1])) continue;
      const fp = join(mdir, f);
      const st = await lstat(fp).catch(() => null);
      // Keep recently uploaded blobs for 10 min so another device mid-upload does not lose staged images.
      if (st && st.isFile() && !st.isSymbolicLink() && (recentToo || nowMs - st.mtimeMs >= CHAR_MEDIA_GRACE_MS)) {
        await unlink(fp).catch(() => undefined);
      }
    }
  } catch { /* no media dir yet */ }
}

const ctOf = (req: IncomingMessage) => (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();

export async function characterLibraryRoute(req: IncomingMessage, res: ServerResponse, path: string, kit: CharLibraryKit): Promise<void> {
  const dir = join(kit.dataDir, CHAR_LIBRARY_ID);
  const mdir = join(dir, 'media');
  const method = req.method ?? 'GET';
  const rest = path.slice('/api/character-library'.length).split('/').filter(Boolean);

  if (rest.length === 0) {
    if (method === 'GET') {
      if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      return void await serial(async () => {
        const resCur = await readCurrent(dir);
        if (!resCur.ok) return kit.fail(res, 500, 'corrupt', resCur.message);
        const cur = resCur.data;
        if (!cur) return kit.send(res, 200, { ok: true, envelope: null, updatedAt: null });
        return kit.send(res, 200, { ok: true, envelope: cur.envelope, updatedAt: cur.parsed.story.updatedAt });
      });
    }
    if (method !== 'PUT' && method !== 'DELETE') return kit.fail(res, 405, 'bad_request', 'Use GET, PUT or DELETE.');
    if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    if (ctOf(req) !== 'application/json') return kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
    const raw = await kit.readBody(req, MAX_ENVELOPE_V2_BYTES + 4096);
    if (raw === null) return kit.fail(res, 413, 'payload_too_large', 'Character library envelope exceeds server limit.');
    let body: { envelope?: unknown; base?: unknown };
    try {
      const v: unknown = JSON.parse(raw);
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
      body = v as typeof body;
    } catch {
      return kit.fail(res, 400, 'bad_request', 'Invalid JSON.');
    }
    if (method === 'DELETE') {
      return void await serial(async () => {
        const resCur = await readCurrent(dir);
        if (!resCur.ok) return kit.fail(res, 500, 'corrupt', resCur.message);
        const have = resCur.data?.parsed.story.updatedAt ?? null;
        if (have !== null && have !== body.base) return kit.fail(res, 412, 'conflict', 'The character library changed on another device.');
        if (have !== null) await unlink(join(dir, ENVELOPE_FILE));
        // An image never changes once it is stored, so one that stays would keep out the same one sealed with another key.
        await sweepUnusedCharMedia(mdir, new Set(), true);
        return kit.send(res, 200, { ok: true });
      });
    }
    if (typeof body.envelope !== 'string') return kit.fail(res, 400, 'bad_request', 'Missing encrypted envelope.');
    const parsed = validEnvelope(body.envelope);
    if (!parsed) return kit.fail(res, 400, 'invalid_envelope', 'Invalid encrypted character library envelope.');
    const base = body.base === null || body.base === undefined ? null : typeof body.base === 'number' && Number.isFinite(body.base) ? body.base : undefined;
    if (base === undefined) return kit.fail(res, 400, 'bad_request', 'Invalid base.');

    return void await serial(async () => {
      const resCur = await readCurrent(dir);
      if (!resCur.ok) return kit.fail(res, 500, 'corrupt', resCur.message);
      const cur = resCur.data;
      const have = cur ? cur.parsed.story.updatedAt : null;
      if (have !== base) {
        return kit.send(res, 412, {
          ok: false,
          error: { code: 'conflict', message: 'The character library changed on another device.' },
          ...(cur ? { envelope: cur.envelope, updatedAt: cur.parsed.story.updatedAt } : {}),
        });
      }
      if (cur && parsed.story.updatedAt <= cur.parsed.story.updatedAt && body.envelope !== cur.envelope) {
        return kit.fail(res, 409, 'stale', 'Newer updatedAt timestamp is required when changing the character library.');
      }
      // Verify referenced blobs exist before committing envelope.
      const usage = await charMediaUsage(mdir);
      if (usage.bad) return kit.fail(res, 500, 'io', 'Character media directory is unusable.');
      const missing = parsed.media.filter((id) => !usage.ids.has(id));
      if (missing.length) return kit.fail(res, 409, 'media_missing', 'Upload character images before saving.', { missing });
      await atomicWrite(dir, ENVELOPE_FILE, body.envelope as string);
      await sweepUnusedCharMedia(mdir, new Set(parsed.media));
      return kit.send(res, 200, { ok: true, updatedAt: parsed.story.updatedAt });
    });
  }

  if (rest[0] === 'media' && rest.length === 2) {
    const mid = rest[1]!;
    if (mid === 'missing') {
      if (method !== 'POST') return kit.fail(res, 405, 'bad_request', 'Use POST.');
      if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      const text = await kit.readBody(req, 256 * 1024);
      if (text === null) return kit.fail(res, 413, 'payload_too_large', 'Request is too large.');
      let ids: string[] = [];
      try {
        const j = JSON.parse(text) as { ids?: unknown };
        if (Array.isArray(j.ids)) ids = j.ids.filter((x): x is string => typeof x === 'string' && MEDIA_ID_RE.test(x)).slice(0, MAX_MEDIA_COUNT_V2);
      } catch {
        return kit.fail(res, 400, 'bad_request', 'Invalid JSON.');
      }
      return void await serial(async () => {
        const usage = await charMediaUsage(mdir);
        if (usage.bad) return kit.fail(res, 500, 'io', 'Character media directory is unusable.');
        return kit.send(res, 200, { ok: true, missing: ids.filter((id) => !usage.ids.has(id)) });
      });
    }
    if (!MEDIA_ID_RE.test(mid)) return kit.fail(res, 400, 'invalid_id', 'Invalid media id.');
    const file = join(mdir, `${mid}.bin`);
    if (method === 'GET') {
      if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      const bytes = await safeReadBuffer(file, MAX_BLOB);
      if (!bytes) return kit.fail(res, 404, 'not_found', 'Image not found.');
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': bytes.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      res.end(bytes);
      return;
    }
    if (method !== 'PUT') return kit.fail(res, 405, 'bad_request', 'Use GET or PUT.');
    if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    if (ctOf(req) !== 'application/octet-stream') return kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/octet-stream.');
    const bytes = await readBuffer(req, MAX_BLOB);
    if (bytes === null) return kit.fail(res, 413, 'payload_too_large', 'Encrypted image exceeds server limit.');
    if (!isMediaBlob(new Uint8Array(bytes))) return kit.fail(res, 400, 'invalid_media', 'Not a valid encrypted image blob.');
    return void await serial(async () => {
      const usage = await charMediaUsage(mdir);
      if (usage.bad) return kit.fail(res, 500, 'io', 'Character media directory is unusable.');
      if (usage.ids.has(mid)) {
        const prev = await safeReadBuffer(file, MAX_BLOB);
        if (prev && (prev.length !== bytes.length || !prev.equals(bytes))) {
          return kit.fail(res, 409, 'media_conflict', 'This media id already holds different content; media is immutable.');
        }
        const now = new Date();
        await utimes(file, now, now).catch(() => undefined);
        return kit.send(res, 200, { ok: true });
      }
      const nextCount = usage.ids.size + 1;
      const nextTotal = usage.totalBytes + bytes.byteLength;
      if (nextCount > MAX_MEDIA_COUNT_V2 || nextTotal > MAX_MEDIA_TOTAL_BYTES_V2) {
        return kit.fail(res, 413, 'payload_too_large', 'The Character Library has reached its image storage limit.');
      }
      await atomicWrite(mdir, `${mid}.bin`, bytes);
      return kit.send(res, 200, { ok: true });
    });
  }

  return kit.fail(res, 404, 'bad_request', 'Unknown character library route.');
}

/**
 * Passwordless Character Library server store (`/api/plain-characters` & `/api/plain-characters/media/:mediaId`).
 * Stored under `<dataDir>/plain-characters/` so users without a Master Vault can still share reusable characters
 * and sprites across devices seamlessly.
 */
const PLAIN_CHAR_DIR = 'plain-characters';
const PLAIN_CHAR_FILE = 'current.json';
const MAX_PLAIN_CHARS_BYTES = 16 * 1024 * 1024;

/** The stored library, or null when there is none or its file is damaged. Throws when it cannot be read right now. */
async function readPlainLibrary(dir: string): Promise<{ characters: unknown[]; mediaIndex: unknown; updatedAt: number } | null> {
  let text: string;
  try {
    text = await readFile(join(dir, PLAIN_CHAR_FILE), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  try {
    const { characters, mediaIndex, updatedAt } = JSON.parse(text) as { characters?: unknown; mediaIndex?: unknown; updatedAt?: unknown };
    return Array.isArray(characters) && typeof updatedAt === 'number' ? { characters, mediaIndex, updatedAt } : null;
  } catch { return null; }
}

export async function plainCharacterLibraryRoute(req: IncomingMessage, res: ServerResponse, path: string, kit: CharLibraryKit): Promise<void> {
  const dir = join(kit.dataDir, PLAIN_CHAR_DIR);
  const mdir = join(dir, 'media');
  const method = req.method ?? 'GET';
  const rest = path.slice('/api/plain-characters'.length).split('/').filter(Boolean);

  if (rest.length === 0) {
    if (method === 'GET') {
      if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      return void await serial(async () => {
        const p = join(dir, PLAIN_CHAR_FILE);
        try {
          const st = await lstat(p);
          if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_PLAIN_CHARS_BYTES) return kit.fail(res, 500, 'corrupt', 'Stored character library file is invalid.');
          const data = JSON.parse(await readFile(p, 'utf8')) as { characters?: unknown; mediaIndex?: unknown; updatedAt?: unknown };
          if (!Array.isArray(data.characters) || typeof data.updatedAt !== 'number') return kit.fail(res, 500, 'corrupt', 'Stored character library file is damaged.');
          return kit.send(res, 200, { ok: true, data });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return kit.send(res, 200, { ok: true, data: null });
          return kit.fail(res, 500, 'io', 'Could not read stored character library.');
        }
      });
    }
    if (method !== 'PUT') return kit.fail(res, 405, 'bad_request', 'Use GET or PUT.');
    if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    if (ctOf(req) !== 'application/json') return kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
    const raw = await kit.readBody(req, MAX_PLAIN_CHARS_BYTES);
    if (raw === null) return kit.fail(res, 413, 'payload_too_large', 'Character library exceeds server limit.');
    let body: { characters?: unknown; mediaIndex?: unknown; updatedAt?: unknown; base?: unknown };
    try {
      const v: unknown = JSON.parse(raw);
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
      body = v as typeof body;
    } catch {
      return kit.fail(res, 400, 'bad_request', 'Invalid JSON.');
    }
    if (!Array.isArray(body.characters) || !Array.isArray(body.mediaIndex) || typeof body.updatedAt !== 'number' || !Number.isFinite(body.updatedAt)) {
      return kit.fail(res, 400, 'bad_request', 'Invalid character library payload (characters, mediaIndex array and updatedAt are required).');
    }
    if (body.mediaIndex.length > MAX_MEDIA_COUNT_V2) {
      return kit.fail(res, 413, 'payload_too_large', 'Too many character media entries.');
    }
    const mediaIndex: Array<{ id: string; type: string }> = [];
    for (const x of body.mediaIndex) {
      const id = String((x as { id?: unknown })?.id ?? '');
      const type = typeof (x as { type?: unknown })?.type === 'string' ? (x as { type: string }).type : '';
      if (!x || typeof x !== 'object' || !MEDIA_ID_RE.test(id) || !ALLOWED_IMAGE_TYPES.has(type)) {
        return kit.fail(res, 400, 'bad_request', 'Invalid mediaIndex entry.');
      }
      mediaIndex.push({ id, type });
    }
    const characters = body.characters, updatedAt = body.updatedAt;
    // A page from before versions were compared sends no base, so it cannot replace a library it may not know.
    const base = body.base === null || body.base === undefined ? null : typeof body.base === 'number' && Number.isFinite(body.base) ? body.base : undefined;
    if (base === undefined) return kit.fail(res, 400, 'bad_request', 'Invalid base.');
    return void await serial(async () => {
      const cur = await readPlainLibrary(dir);
      if ((cur?.updatedAt ?? null) !== base) {
        return kit.send(res, 412, { ok: false, error: { code: 'conflict', message: 'The character library changed on another device.' }, data: cur });
      }
      if (cur && updatedAt <= cur.updatedAt) return kit.fail(res, 409, 'stale', 'Newer updatedAt timestamp is required when changing the character library.');
      // Verify every referenced image already exists on disk before committing metadata.
      const usage = await charMediaUsage(mdir);
      if (usage.bad) return kit.fail(res, 500, 'io', 'Character media directory is unusable.');
      const missing = mediaIndex.map((m) => m.id).filter((id) => !usage.ids.has(id));
      if (missing.length) return kit.fail(res, 409, 'media_missing', 'Upload character images before saving.', { missing });
      const payload = JSON.stringify({ characters, mediaIndex, updatedAt });
      await atomicWrite(dir, PLAIN_CHAR_FILE, payload);
      // Kept if a character names it, listed or not: a device leaves out of its list the images it could not download.
      await sweepUnusedCharMedia(mdir, new Set([...payload.matchAll(/"([0-9a-f]{32})"/g)].map((m) => m[1] ?? '')));
      return kit.send(res, 200, { ok: true, updatedAt });
    });
  }

  if (rest[0] === 'media' && rest.length === 2) {
    const mid = rest[1]!;
    if (mid === 'missing') {
      if (method !== 'POST') return kit.fail(res, 405, 'bad_request', 'Use POST.');
      if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      const text = await kit.readBody(req, 256 * 1024);
      if (text === null) return kit.fail(res, 413, 'payload_too_large', 'Request is too large.');
      let ids: string[] = [];
      try {
        const j = JSON.parse(text) as { ids?: unknown };
        if (Array.isArray(j.ids)) ids = j.ids.filter((x): x is string => typeof x === 'string' && MEDIA_ID_RE.test(x)).slice(0, MAX_MEDIA_COUNT_V2);
      } catch {
        return kit.fail(res, 400, 'bad_request', 'Invalid JSON.');
      }
      return void await serial(async () => {
        const usage = await charMediaUsage(mdir);
        if (usage.bad) return kit.fail(res, 500, 'io', 'Character media directory is unusable.');
        return kit.send(res, 200, { ok: true, missing: ids.filter((id) => !usage.ids.has(id)) });
      });
    }
    if (!MEDIA_ID_RE.test(mid)) return kit.fail(res, 400, 'invalid_id', 'Invalid media id.');
    const file = join(mdir, `${mid}.bin`);
    if (method === 'GET') {
      if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      const bytes = await safeReadBuffer(file, MAX_MEDIA_ITEM_BYTES);
      if (!bytes) return kit.fail(res, 404, 'not_found', 'Image not found.');
      const sn = sniffImage(new Uint8Array(bytes));
      if (!sn.ok) return kit.fail(res, 500, 'corrupt', 'Stored image is damaged.');
      res.writeHead(200, { 'content-type': sn.type, 'content-length': bytes.length, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
      res.end(bytes);
      return;
    }
    if (method !== 'PUT') return kit.fail(res, 405, 'bad_request', 'Use GET or PUT.');
    if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    const bytes = await readBuffer(req, MAX_MEDIA_ITEM_BYTES);
    if (bytes === null) return kit.fail(res, 413, 'payload_too_large', 'Image exceeds 8 MB limit.');
    const sn = sniffImage(new Uint8Array(bytes));
    if (!sn.ok) return kit.fail(res, 400, 'invalid_media', sn.reason);
    return void await serial(async () => {
      const usage = await charMediaUsage(mdir);
      if (usage.bad) return kit.fail(res, 500, 'io', 'Character media directory is unusable.');
      if (usage.ids.has(mid)) {
        const prev = await safeReadBuffer(file, MAX_MEDIA_ITEM_BYTES);
        if (prev && (prev.length !== bytes.length || !prev.equals(bytes))) {
          return kit.fail(res, 409, 'media_conflict', 'This media id already holds different content; media is immutable.');
        }
        const now = new Date();
        await utimes(file, now, now).catch(() => undefined);
        return kit.send(res, 200, { ok: true });
      }
      const nextCount = usage.ids.size + 1;
      const nextTotal = usage.totalBytes + bytes.byteLength;
      if (nextCount > MAX_MEDIA_COUNT_V2 || nextTotal > MAX_MEDIA_TOTAL_BYTES_V2) {
        return kit.fail(res, 413, 'payload_too_large', 'The Character Library has reached its image storage limit.');
      }
      await atomicWrite(mdir, `${mid}.bin`, bytes);
      return kit.send(res, 200, { ok: true, id: mid, type: sn.type });
    });
  }

  return kit.fail(res, 404, 'bad_request', 'Unknown plain character library route.');
}
