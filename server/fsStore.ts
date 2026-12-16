/**
 * Shared atomic file persistence, symlink-safe reads, and JSON-aware secret redaction for server stores.
 * Retries transient Windows EPERM/EBUSY/EACCES rename races caused by concurrent readers or AV scanners.
 */
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';

const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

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

export async function atomicWriteFile(
  path: string,
  data: string | Uint8Array,
  opts: { mode?: number; fsync?: boolean } = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
  let fh: Awaited<ReturnType<typeof open>> | null = null;
  try {
    fh = await open(tmp, 'wx', opts.mode ?? 0o666);
    if (typeof data === 'string') await fh.writeFile(data, 'utf8');
    else await fh.writeFile(data);
    if (opts.fsync) await fh.sync();
    await fh.close();
    fh = null;
    await renameWithRetry(tmp, path);
  } catch (e) {
    if (fh) await fh.close().catch(() => undefined);
    await unlink(tmp).catch(() => undefined);
    throw e;
  }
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
