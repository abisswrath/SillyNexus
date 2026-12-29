/**
 * Shared atomic file persistence, symlink-safe reads, and JSON-aware secret redaction for server stores.
 * Retries transient Windows EPERM/EBUSY/EACCES rename races caused by concurrent readers or AV scanners.
 */
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
/** What network and virtual drives answer that have no way to flush a file. */
const CANNOT_FLUSH = new Set(['EINVAL', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EISDIR']);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function renameWithRetry(from: string, to: string, maxAttempts = 6): Promise<void> {
  let delay = 15;
  for (let attempt = 1; ; attempt++) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code ?? '';
      if (attempt >= maxAttempts || !TRANSIENT_RENAME_CODES.has(code)) throw e;
      await sleep(delay);
      delay = Math.min(200, delay * 2);
    }
  }
}

/** Stories, keys and logs are for the user who runs SillyNexus. Windows ignores these modes; a folder that exists already keeps its own. */
export const PRIVATE_FILE = 0o600, PRIVATE_DIR = 0o700;

/** Replaces a file in one step, and only once the new content is on the disk, so a power cut leaves the old version or the new one. */
export async function atomicWriteFile(path: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: PRIVATE_DIR });
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    fh = await open(tmp, 'wx', PRIVATE_FILE);
    if (typeof data === 'string') await fh.writeFile(data, 'utf8');
    else await fh.writeFile(data);
    await fh.sync().catch((e: NodeJS.ErrnoException) => { if (!CANNOT_FLUSH.has(e.code ?? '')) throw e; });
    await fh.close();
    fh = null;
    await renameWithRetry(tmp, path);
  } catch (e) {
    if (fh) await fh.close().catch(() => undefined);
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
}

/** What the user can do about a file that could not be read or written. Null when the error is about something else. */
export function fileProblem(e: unknown): { status: number; code: string; message: string } | null {
  const err = e as NodeJS.ErrnoException | null | undefined;
  if (err?.code === 'ENOSPC' || err?.code === 'EDQUOT') {
    return { status: 507, code: 'disk_full', message: 'The disk of the computer that runs SillyNexus is full, so nothing can be saved there. Free some space on it, then try again.' };
  }
  if (typeof err?.path !== 'string' || typeof err.syscall !== 'string' || err.syscall.startsWith('spawn')) return null;
  return { status: 500, code: 'storage_error', message: 'SillyNexus could not use its folder on the computer that runs it. Check that the folder still exists and is not read-only, and that no antivirus or cloud-sync program is blocking it. Then try again.' };
}

export async function safeReadBuffer(path: string, maxBytes: number): Promise<Buffer | null> {
  try {
    const st = await lstat(path);
    if (!st.isFile() || st.isSymbolicLink() || st.size > maxBytes) return null;
    return await readFile(path);
  } catch {
    return null;
  }
}

export async function safeReadText(path: string, maxBytes: number): Promise<string | null> {
  const buf = await safeReadBuffer(path, maxBytes);
  return buf === null ? null : buf.toString('utf8');
}

/** Redacts raw secrets, JSON-escaped forms (for `"` / `\`), and URI-encoded forms from logs/errors. */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) {
    if (!s || s.length < 4) continue;
    const variants = new Set<string>([s]);
    const jsonEscaped = JSON.stringify(s).slice(1, -1);
    if (jsonEscaped && jsonEscaped !== s) variants.add(jsonEscaped);
    try {
      const uriEncoded = encodeURIComponent(s);
      if (uriEncoded && uriEncoded !== s) variants.add(uriEncoded);
    } catch { /* ignore */ }
    for (const v of variants) {
      if (v.length >= 4 && out.includes(v)) out = out.split(v).join('[redacted]');
    }
  }
  return out;
}
