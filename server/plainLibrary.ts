/**
 * Passwordless story sync store on the server (`/api/plain-stories/*`).
 *
 * Lives in `<dataDir>/plain/` completely separate from encrypted vaults in `<dataDir>/`,
 * so users who prefer zero-friction passwordless play still get full multi-device sync
 * (PC, phone over Wi-Fi LAN or private Tailscale) for stories and all their artwork.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { lstat, readdir, readFile, rm, unlink, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { LEGACY_MEDIA_ID_RE, MAX_MEDIA_COUNT_V2, MAX_MEDIA_ITEM_BYTES, MAX_MEDIA_TOTAL_BYTES_V2 } from '../src/core/vaultEnvelope.ts';
import { sniffImage } from '../src/core/media.ts';
import { collectStoryMediaRefs } from '../src/core/mediaRefs.ts';
import { atomicWriteFile, safeReadBuffer } from './fsStore.ts';
import { DEFAULT_MAX_STORY_BYTES, MEDIA_GRACE_MS, STORY_ID } from './library.ts';
import { deleteStoryLog } from './telemetry.ts';

const metaCache = new Map<string, { mtimeMs: number; size: number; meta: PlainStoryMeta }>();
const MAX_META_CACHE = 2000;

/** Collects every media id referenced by a plain story JSON document (including turn/swipe snapshots) for orphan GC. */
function referencedPlainMedia(doc: unknown): Set<string> {
  return collectStoryMediaRefs(doc, LEGACY_MEDIA_ID_RE);
}

async function sweepUnusedPlainMedia(mdir: string, keep: Set<string>): Promise<void> {
  const nowMs = Date.now();
  try {
    const dirSt = await lstat(mdir);
    if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) return;
    for (const name of await readdir(mdir)) {
      const m = MEDIA_FILE_RE.exec(name);
      if (!m?.[1] || keep.has(m[1])) continue;
      const fp = join(mdir, name);
      const st = await lstat(fp).catch(() => null);
      if (st && st.isFile() && !st.isSymbolicLink() && nowMs - st.mtimeMs >= MEDIA_GRACE_MS) {
        await unlink(fp).catch(() => undefined);
      }
    }
  } catch { /* no media dir yet */ }
}

async function isUsableMediaDir(mdir: string): Promise<'ok' | 'absent' | 'bad'> {
  try {
    const st = await lstat(mdir);
    return st.isDirectory() && !st.isSymbolicLink() ? 'ok' : 'bad';
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'bad';
  }
}

export interface PlainStoryMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  turns: number;
  cover?: string;
}

export interface PlainTombstone {
  id: string;
  at: number;
}

export interface PlainLibraryKit {
  dataDir: string;
  send(res: ServerResponse, status: number, body: unknown): void;
  fail(res: ServerResponse, status: number, code: string, message: string, extra?: Record<string, unknown>): void;
  readAllowed(req: IncomingMessage): boolean;
  originAllowed(req: IncomingMessage): boolean;
  readBody(req: IncomingMessage, max: number): Promise<string | null>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const ctOf = (req: IncomingMessage) => (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
const TOMBSTONE_RE = /^([\w-]{1,64})\.deleted\.json$/;
const STORY_FILE_RE = /^([\w-]{1,64})\.json$/;
const MEDIA_FILE_RE = /^([0-9a-f]{16,64})\.bin$/;

const locks = new Map<string, Promise<unknown>>();
async function serial<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => undefined);
  locks.set(key, tail);
  try {
    return await next;
  } finally {
    if (locks.get(key) === tail) locks.delete(key);
  }
}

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

async function atomicWrite(path: string, data: string | Uint8Array): Promise<void> {
  await atomicWriteFile(path, data);
}

async function safeReadFile(path: string, maxBytes: number): Promise<Buffer | null> {
  return safeReadBuffer(path, maxBytes);
}

function extractMeta(doc: unknown, expectedId: string): PlainStoryMeta | null {
  if (!isObj(doc) || doc.id !== expectedId) return null;
  if (!Array.isArray(doc.turns)) return null;
  const updatedAt = typeof doc.updatedAt === 'number' && Number.isFinite(doc.updatedAt) && doc.updatedAt >= 0 ? doc.updatedAt : null;
  if (updatedAt === null) return null;
  const createdAt = typeof doc.createdAt === 'number' && Number.isFinite(doc.createdAt) && doc.createdAt >= 0 ? doc.createdAt : updatedAt;
  const title = typeof doc.title === 'string' && doc.title.trim() ? doc.title.slice(0, 200) : 'Untitled story';
  const turns = doc.turns.length;
  const cover = typeof doc.cover === 'string' && LEGACY_MEDIA_ID_RE.test(doc.cover) ? doc.cover : undefined;
  return { id: expectedId, title, createdAt, updatedAt, turns, ...(cover ? { cover } : {}) };
}

/** Versions refused because another device saved first. Nobody else may have those turns, so the latest few are kept. */
const refusedCopies = async (dir: string, id: string): Promise<string[]> =>
  (await readdir(dir).catch(() => [])).filter((n) => n.startsWith(`${id}.conflict-`)).sort();

/** One file per version it was based on: trying again replaces it instead of adding another. */
async function keepRefused(dir: string, id: string, base: number, data: string): Promise<string | undefined> {
  const name = `${id}.conflict-${base}.json`;
  try { await atomicWrite(join(dir, name), data); } catch { return undefined; }
  for (const old of (await refusedCopies(dir, id)).filter((n) => n !== name).slice(0, -2)) await unlink(join(dir, old)).catch(() => undefined);
  return name;
}

async function mediaUsage(mdir: string): Promise<{ ids: Map<string, number>; totalBytes: number; bad: boolean }> {
  const ids = new Map<string, number>();
  let totalBytes = 0;
  try {
    const st = await lstat(mdir);
    if (!st.isDirectory() || st.isSymbolicLink()) return { ids, totalBytes, bad: true };
    for (const name of await readdir(mdir)) {
      const m = MEDIA_FILE_RE.exec(name);
      if (!m?.[1]) continue;
      const fst = await lstat(join(mdir, name)).catch(() => null);
      if (!fst || !fst.isFile() || fst.isSymbolicLink()) continue;
      ids.set(m[1], fst.size);
      totalBytes += fst.size;
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return { ids, totalBytes, bad: true };
  }
  return { ids, totalBytes, bad: false };
}

export async function plainLibraryRoute(req: IncomingMessage, res: ServerResponse, path: string, kit: PlainLibraryKit): Promise<void> {
  const dir = join(kit.dataDir, 'plain');
  const method = req.method ?? 'GET';
  const rest = path.slice('/api/plain-stories'.length).split('/').filter(Boolean);

  // GET /api/plain-stories — list all passwordless stories & tombstones
  if (rest.length === 0) {
    if (method !== 'GET') return kit.fail(res, 405, 'bad_request', 'Use GET.');
    if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    let names: string[] = [];
    try { names = await readdir(dir); } catch { names = []; }
    const stories: PlainStoryMeta[] = [];
    const seen = new Set<string>();
    const livePaths = new Set<string>();
    for (const name of names) {
      const m = STORY_FILE_RE.exec(name);
      if (!m?.[1]) continue;
      const fp = join(dir, name);
      livePaths.add(fp);
      const st = await lstat(fp).catch(() => null);
      if (!st || !st.isFile() || st.isSymbolicLink() || st.size > DEFAULT_MAX_STORY_BYTES) continue;
      const cached = metaCache.get(fp);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
        stories.push(cached.meta);
        seen.add(cached.meta.id);
        continue;
      }
      const raw = await readFile(fp).catch(() => null);
      if (!raw) continue;
      try {
        const meta = extractMeta(JSON.parse(raw.toString('utf8')), m[1]);
        if (meta) {
          if (metaCache.size >= MAX_META_CACHE) metaCache.clear();
          metaCache.set(fp, { mtimeMs: st.mtimeMs, size: st.size, meta });
          stories.push(meta);
          seen.add(meta.id);
        }
      } catch { /* ignore unreadable file */ }
    }
    const dirPrefix = dir + (dir.endsWith('\\') || dir.endsWith('/') ? '' : process.platform === 'win32' ? '\\' : '/');
    for (const key of metaCache.keys()) {
      if (key.startsWith(dirPrefix) && !livePaths.has(key)) metaCache.delete(key);
    }
    const deleted: PlainTombstone[] = [];
    for (const name of names) {
      const m = TOMBSTONE_RE.exec(name);
      if (!m?.[1] || seen.has(m[1])) continue;
      const raw = await safeReadFile(join(dir, name), 4096);
      if (!raw) continue;
      try {
        const t = JSON.parse(raw.toString('utf8')) as { id?: unknown; at?: unknown };
        if (t.id === m[1] && typeof t.at === 'number' && Number.isFinite(t.at)) deleted.push({ id: m[1], at: t.at });
      } catch { /* ignore */ }
    }
    stories.sort((a, b) => b.updatedAt - a.updatedAt);
    deleted.sort((a, b) => a.id.localeCompare(b.id));
    return kit.send(res, 200, { ok: true, stories, deleted });
  }

  const id = rest[0]!;
  if (!STORY_ID.test(id)) return kit.fail(res, 400, 'invalid_id', 'Invalid story id.');
  const lockKey = `plain:${id.toLowerCase()}`;
  const storyFile = join(dir, `${id}.json`);
  const tombstoneFile = join(dir, `${id}.deleted.json`);
  const mdir = join(dir, `${id}.media`);

  // /api/plain-stories/:id
  if (rest.length === 1) {
    if (method === 'GET') {
      if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      return void await serial(lockKey, async () => {
        const raw = await safeReadFile(storyFile, DEFAULT_MAX_STORY_BYTES);
        if (!raw) return kit.fail(res, 404, 'not_found', 'Story not found on server.');
        try {
          const story: unknown = JSON.parse(raw.toString('utf8'));
          if (!extractMeta(story, id)) return kit.fail(res, 500, 'corrupt', 'Stored story file is damaged.');
          return kit.send(res, 200, { ok: true, story });
        } catch {
          return kit.fail(res, 500, 'corrupt', 'Stored story file is damaged.');
        }
      });
    }
    if (method === 'PUT') {
      if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      if (ctOf(req) !== 'application/json') return kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
      const raw = await kit.readBody(req, DEFAULT_MAX_STORY_BYTES);
      if (raw === null) return kit.fail(res, 413, 'payload_too_large', 'Story exceeds server size limit.');
      let body: { story?: unknown; force?: unknown; base?: unknown };
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!isObj(parsed)) throw new Error();
        body = parsed;
      } catch {
        return kit.fail(res, 400, 'bad_request', 'Invalid JSON.');
      }
      const meta = extractMeta(body.story, id);
      if (!meta) return kit.fail(res, 400, 'invalid_story', 'Missing or invalid story object.');
      const base = body.base === undefined ? undefined : (body.base === null ? null : (typeof body.base === 'number' && Number.isFinite(body.base) ? body.base : 'invalid'));
      if (base === 'invalid') return kit.fail(res, 400, 'bad_request', 'Invalid base revision.');
      const serialized = JSON.stringify(body.story);
      return void await serial(lockKey, async () => {
        if (body.force !== true) {
          // Guard against resurrecting a story deleted more recently on another device.
          const tombRaw = await safeReadFile(tombstoneFile, 4096);
          if (tombRaw) {
            try {
              const t = JSON.parse(tombRaw.toString('utf8')) as { at?: unknown };
              if (typeof t.at === 'number' && Number.isFinite(t.at) && t.at >= meta.updatedAt) {
                return kit.send(res, 409, { ok: false, error: { code: 'deleted', message: 'This story was deleted on another device.' }, deletedAt: t.at });
              }
            } catch { /* ignore corrupt tombstone */ }
          }
          // Avoid silently clobbering concurrent or newer server revisions unless forced.
          const existingRaw = await safeReadFile(storyFile, DEFAULT_MAX_STORY_BYTES);
          if (existingRaw) {
            try {
              const existing = JSON.parse(existingRaw.toString('utf8')) as { playthrough?: unknown; turns?: unknown };
              const existingMeta = extractMeta(existing, id);
              if (existingMeta) {
                const older = existingMeta.updatedAt > meta.updatedAt;
                // A page from before playthroughs existed drops all of them but the open one.
                const dropsRuns = !!existing.playthrough && !(body.story as { playthrough?: unknown }).playthrough;
                // The same date and turns are the same version, uploaded twice.
                const ids = (turns: unknown) => JSON.stringify((turns as { id?: unknown }[]).map((t) => t?.id));
                const again = meta.updatedAt === existingMeta.updatedAt && ids(existing.turns) === ids((body.story as { turns: unknown }).turns);
                const stale = base !== undefined && base !== existingMeta.updatedAt && !again;
                if (older || dropsRuns || stale) {
                  const conflictFile = await keepRefused(dir, id, base ?? meta.updatedAt, serialized);
                  const message = older ? 'A newer version of this story is on the server.' : 'The story changed on another device.';
                  return kit.send(res, 409, { ok: false, error: { code: 'stale', message }, updatedAt: existingMeta.updatedAt, ...(conflictFile ? { conflictFile } : {}) });
                }
              }
            } catch { /* overwrite corrupt file */ }
          }
        }
        await atomicWrite(storyFile, serialized);
        metaCache.delete(storyFile);
        await unlink(tombstoneFile).catch(() => undefined);
        await sweepUnusedPlainMedia(mdir, referencedPlainMedia(body.story));
        return kit.send(res, 200, { ok: true, updatedAt: meta.updatedAt });
      });
    }
    if (method === 'DELETE') {
      if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      // When it was deleted on a device that had no connection. What another device saved after that stays.
      const since = new URL(req.url ?? '/', 'http://x').searchParams.get('at');
      if (since !== null && !/^\d{1,16}$/.test(since)) return kit.fail(res, 400, 'bad_request', 'Invalid deletion date.');
      return void await serial(lockKey, async () => {
        const raw = await safeReadFile(storyFile, DEFAULT_MAX_STORY_BYTES);
        let saved = 0;
        try { saved = (raw && extractMeta(JSON.parse(raw.toString('utf8')), id)?.updatedAt) || 0; } catch { /* a damaged file can go */ }
        if (since !== null && saved > Number(since)) return kit.fail(res, 409, 'stale', 'This story was changed on another device after it was deleted.');
        // Unlink live story file first and surface real FS errors instead of reporting a phantom deletion.
        try {
          await unlink(storyFile);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        }
        metaCache.delete(storyFile);
        // Not before the version it deletes, whose device may have a clock that runs ahead. Other devices would send theirs again.
        const at = Math.max(Date.now(), saved);
        await atomicWrite(tombstoneFile, JSON.stringify({ id, at }));
        await rm(mdir, { recursive: true, force: true }).catch(() => undefined);
        for (const copy of await refusedCopies(dir, id)) await unlink(join(dir, copy)).catch(() => undefined);
        await deleteStoryLog(kit.dataDir, id);
        return kit.send(res, 200, { ok: true, deletedAt: at });
      });
    }
    return kit.fail(res, 405, 'bad_request', 'Use GET, PUT or DELETE.');
  }

  // /api/plain-stories/:id/media/...
  if (rest[1] === 'media' && rest.length === 3) {
    const mid = rest[2]!;
    if (mid === 'missing') {
      if (method !== 'POST') return kit.fail(res, 405, 'bad_request', 'Use POST.');
      if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      const text = await kit.readBody(req, 256 * 1024);
      if (text === null) return kit.fail(res, 413, 'payload_too_large', 'Request is too large.');
      let ids: string[] = [];
      try {
        const j = JSON.parse(text) as { ids?: unknown };
        if (Array.isArray(j.ids)) ids = j.ids.filter((x): x is string => typeof x === 'string' && LEGACY_MEDIA_ID_RE.test(x)).slice(0, MAX_MEDIA_COUNT_V2);
      } catch {
        return kit.fail(res, 400, 'bad_request', 'Invalid JSON.');
      }
      return void await serial(lockKey, async () => {
        const usage = await mediaUsage(mdir);
        if (usage.bad) return kit.fail(res, 500, 'io', 'Story media directory is unusable.');
        return kit.send(res, 200, { ok: true, missing: ids.filter((x) => !usage.ids.has(x)) });
      });
    }

    if (!LEGACY_MEDIA_ID_RE.test(mid)) return kit.fail(res, 400, 'invalid_id', 'Invalid media id.');
    const mediaPath = join(mdir, `${mid}.bin`);

    if (method === 'GET') {
      if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      const dirState = await isUsableMediaDir(mdir);
      if (dirState === 'bad') return kit.fail(res, 500, 'io', 'Story media directory is unusable.');
      if (dirState === 'absent') return kit.fail(res, 404, 'not_found', 'Image not found.');
      const bytes = await safeReadFile(mediaPath, MAX_MEDIA_ITEM_BYTES);
      if (!bytes) return kit.fail(res, 404, 'not_found', 'Image not found.');
      const sn = sniffImage(new Uint8Array(bytes));
      if (!sn.ok) return kit.fail(res, 500, 'corrupt', 'Stored image is damaged.');
      res.writeHead(200, {
        'content-type': sn.type,
        'content-length': String(bytes.byteLength),
        'cache-control': 'private, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
      });
      res.end(bytes);
      return;
    }

    if (method === 'PUT') {
      if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
      const bytes = await readBuffer(req, MAX_MEDIA_ITEM_BYTES);
      if (bytes === null) return kit.fail(res, 413, 'payload_too_large', 'Image exceeds 8 MB limit.');
      const sn = sniffImage(new Uint8Array(bytes));
      if (!sn.ok) return kit.fail(res, 400, 'invalid_media', sn.reason);
      return void await serial(lockKey, async () => {
        const usage = await mediaUsage(mdir);
        if (usage.bad) return kit.fail(res, 500, 'io', 'Story media directory is unusable.');
        if (usage.ids.has(mid)) {
          const prev = await safeReadFile(mediaPath, MAX_MEDIA_ITEM_BYTES);
          if (prev && (prev.length !== bytes.length || !prev.equals(bytes))) {
            return kit.fail(res, 409, 'media_conflict', 'This media id already holds different content; media is immutable.');
          }
          const now = new Date();
          await utimes(mediaPath, now, now).catch(() => undefined);
          return kit.send(res, 200, { ok: true });
        }
        const prevSize = usage.ids.get(mid) ?? 0;
        const nextCount = usage.ids.has(mid) ? usage.ids.size : usage.ids.size + 1;
        const nextTotal = usage.totalBytes - prevSize + bytes.byteLength;
        if (nextCount > MAX_MEDIA_COUNT_V2 || nextTotal > MAX_MEDIA_TOTAL_BYTES_V2) {
          return kit.fail(res, 413, 'payload_too_large', 'This story has reached its image storage limit.');
        }
        await atomicWrite(mediaPath, bytes);
        return kit.send(res, 200, { ok: true, id: mid, type: sn.type });
      });
    }

    return kit.fail(res, 405, 'bad_request', 'Use GET or PUT.');
  }

  return kit.fail(res, 404, 'not_found', 'Unknown plain stories endpoint.');
}
