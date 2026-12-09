import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseEnvelope, type VaultEnvelope } from '../src/core/vaultEnvelope.ts';

/** Request helpers owned by server/app.ts, passed in so this module reuses its origin and body rules. Session auth runs before this route. */
export interface RouteKit {
  dataDir: string;
  send(res: ServerResponse, status: number, body: unknown): void;
  fail(res: ServerResponse, status: number, code: string, message: string): void;
  /** GET/HEAD: same-site fetch metadata and any Origin present must be allowed. */
  readAllowed(req: IncomingMessage): boolean;
  /** Mutations: the Origin header must be allowed. */
  originAllowed(req: IncomingMessage): boolean;
  /** Null when the body exceeds `max` bytes. */
  readBody(req: IncomingMessage, max: number): Promise<string | null>;
}

export const EXTRA_PROMPT_ID = 'extra-prompt';
export const MASTER_VAULT_ID = 'master-vault';
export const MAX_EXTRA_ENVELOPE_BYTES = 256 * 1024;
export const MAX_MASTER_ENVELOPE_BYTES = 512 * 1024;
// Kept in a subdirectory so the library's top-level `<id>.json` listing can never show it as a story.
const FILE = 'current.json';
const TOMB = 'deleted.json';

let chain: Promise<unknown> = Promise.resolve();
const serial = <T>(fn: () => Promise<T>): Promise<T> => {
  const next = chain.then(fn, fn);
  chain = next.catch(() => undefined);
  return next;
};

async function readText(path: string): Promise<string | null> {
  try { return await readFile(path, 'utf8'); } catch { return null; }
}

async function atomicWrite(dir: string, name: string, text: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const path = join(dir, name);
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    await writeFile(tmp, text, 'utf8');
    await rename(tmp, path);
  } catch (e) {
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
}

async function tombstone(dir: string): Promise<number | null> {
  const t = await readText(join(dir, TOMB));
  if (!t) return null;
  try {
    const v = (JSON.parse(t) as { deletedAt?: unknown }).deletedAt;
    return typeof v === 'number' ? v : null;
  } catch { return null; }
}

type PresetId = typeof EXTRA_PROMPT_ID | 'saved-protagonist' | typeof MASTER_VAULT_ID;
function matchesRecord(env: VaultEnvelope, id: PresetId) {
  if (env.story.id !== id) return false;
  if (id === EXTRA_PROMPT_ID) return true;
  if (id === MASTER_VAULT_ID) {
    return env.story.title === 'Master vault' && env.version === 2 && !env.media.length && env.wraps.some((w) => w.kind === 'password');
  }
  return env.story.title === 'Saved protagonist'
    && env.version === 2 && !env.media.length && env.wraps.length === 1 && env.wraps[0]?.kind === 'password';
}
const maxBytesFor = (id: PresetId) => (id === MASTER_VAULT_ID ? MAX_MASTER_ENVELOPE_BYTES : MAX_EXTRA_ENVELOPE_BYTES);
async function current(dir: string, id: PresetId): Promise<{ envelope: string; updatedAt: number } | null> {
  const text = await readText(join(dir, FILE));
  if (text === null) return null;
  const p = parseEnvelope(text);
  return p.ok && matchesRecord(p.envelope, id) ? { envelope: text, updatedAt: p.envelope.story.updatedAt } : null;
}

const baseOf = (v: unknown): number | null | undefined => (v === null || v === undefined ? null : typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Each fixed route has its own opaque record and tombstone outside the list of story vaults. */
export async function protectedPresetRoute(req: IncomingMessage, res: ServerResponse, kit: RouteKit, id: PresetId): Promise<void> {
  const dir = join(kit.dataDir, id);
  const maxBytes = maxBytesFor(id);
  const method = req.method ?? 'GET';
  if (method === 'GET') {
    if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    const cur = await serial(() => current(dir, id));
    if (cur) return kit.send(res, 200, { ok: true, envelope: cur.envelope, updatedAt: cur.updatedAt });
    // "Nothing stored" is a normal answer, not an error: browsers log every 4xx in the console.
    const deletedAt = await tombstone(dir);
    return kit.send(res, 200, { ok: true, envelope: null, updatedAt: null, ...(deletedAt !== null ? { deletedAt } : {}) });
  }
  if (method !== 'PUT' && method !== 'DELETE') return kit.fail(res, 405, 'bad_request', 'Method not allowed.');
  if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const raw = await kit.readBody(req, maxBytes + 4096);
  if (raw === null) return kit.fail(res, 413, 'too_large', 'The record is too large.');
  let body: Record<string, unknown>;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    body = v as Record<string, unknown>;
  } catch {
    return kit.fail(res, 400, 'bad_request', 'Invalid JSON.');
  }
  const base = baseOf(body.base);
  if (base === undefined) return kit.fail(res, 400, 'bad_request', 'Invalid base.');
  let text = '';
  let updatedAt = 0;
  if (method === 'PUT') {
    if (typeof body.envelope !== 'string' || Buffer.byteLength(body.envelope, 'utf8') > maxBytes) {
      return kit.fail(res, body.envelope && typeof body.envelope === 'string' ? 413 : 400, 'bad_request', 'Invalid or oversized record.');
    }
    const p = parseEnvelope(body.envelope);
    if (!p.ok || !matchesRecord(p.envelope, id)) return kit.fail(res, 400, 'bad_request', 'Invalid sealed record.');
    text = body.envelope;
    updatedAt = p.envelope.story.updatedAt;
  }
  await serial(async () => {
    const cur = await current(dir, id);
    const have = cur ? cur.updatedAt : null;
    if (have !== base) {
      const deletedAt = cur ? null : await tombstone(dir);
      return kit.send(res, 412, { ok: false, error: { code: 'conflict', message: 'The server copy changed.' }, ...(cur ? { envelope: cur.envelope, updatedAt: cur.updatedAt } : {}), ...(deletedAt !== null ? { deletedAt } : {}) });
    }
    if (method === 'PUT') {
      await atomicWrite(dir, FILE, text);
      await unlink(join(dir, TOMB)).catch(() => undefined);
      return kit.send(res, 200, { ok: true, updatedAt });
    }
    const deletedAt = Date.now();
    if (cur) await unlink(join(dir, FILE)).catch(() => undefined);
    await atomicWrite(dir, TOMB, JSON.stringify({ deletedAt }));
    return kit.send(res, 200, { ok: true, deletedAt });
  });
}
