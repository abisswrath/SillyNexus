import type { IncomingMessage, ServerResponse } from 'node:http';
import { createReadStream } from 'node:fs';
import { appendFile, lstat, mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { PRIVATE_DIR, PRIVATE_FILE, redactSecrets } from './fsStore.ts';
import { STORY_ID } from './library.ts';

export const MAX_TELEMETRY_FILE_BYTES = 64 * 1024 * 1024;
const MAX_TELEMETRY_POST_BYTES = 4 * 1024 * 1024;

export interface TelemetryKit {
  dataDir: string;
  secrets: readonly (string | undefined)[];
  send(res: ServerResponse, status: number, body: unknown, extra?: Record<string, string>): void;
  fail(res: ServerResponse, status: number, code: string, message: string): void;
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

const logDir = (dataDir: string) => join(dataDir, 'telemetry');
const logPath = (dataDir: string, id: string) => join(logDir(dataDir), `${id}.jsonl`);

/** A log can hold the text of its story, so it goes when the story is deleted or encrypted. One that is still there without a password keeps it. */
export async function deleteStoryLog(dataDir: string, id: string): Promise<void> {
  if (await lstat(join(dataDir, 'plain', `${id}.json`)).then(() => true, () => false)) return;
  await serial(() => unlink(logPath(dataDir, id))).catch(() => undefined);
}

/**
 * Opt-in per-story JSONL telemetry log endpoint (`/api/telemetry/:storyId`).
 * Nothing is written here unless the user explicitly enables server-disk logging on a story.
 */
export async function telemetryRoute(req: IncomingMessage, res: ServerResponse, path: string, kit: TelemetryKit): Promise<void> {
  const m = /^\/api\/telemetry\/([\w-]{1,64})$/.exec(path);
  if (!m?.[1] || !STORY_ID.test(m[1])) return kit.fail(res, 404, 'not_found', 'Unknown telemetry route.');
  const id = m[1];
  const file = logPath(kit.dataDir, id);

  if (req.method === 'GET') {
    if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin read is not allowed.');
    await serial(async () => {
      try {
        const st = await lstat(file);
        if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_TELEMETRY_FILE_BYTES) {
          return kit.fail(res, 404, 'not_found', 'No telemetry log for this story.');
        }
        const stream = createReadStream(file);
        res.on('close', () => { if (!res.writableEnded) stream.destroy(); });
        res.writeHead(200, {
          'content-type': 'application/x-ndjson; charset=utf-8',
          'content-disposition': `attachment; filename="${id}.telemetry.jsonl"`,
          'content-length': String(st.size),
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        });
        await pipeline(stream, res).catch(() => undefined);
      } catch {
        if (!res.headersSent) kit.fail(res, 404, 'not_found', 'No telemetry log for this story.');
      }
    });
    return;
  }

  if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin request is not allowed.');

  if (req.method === 'DELETE') {
    await serial(async () => {
      try {
        const st = await lstat(file);
        if (st.isFile() && !st.isSymbolicLink()) await unlink(file);
      } catch { /* already absent */ }
    });
    return kit.send(res, 200, { ok: true });
  }

  if (req.method === 'POST') {
    const raw = await kit.readBody(req, MAX_TELEMETRY_POST_BYTES);
    if (raw === null) return kit.fail(res, 413, 'too_large', 'Telemetry payload is too large.');
    let parsed: unknown;
    try { parsed = JSON.parse(raw); } catch { return kit.fail(res, 400, 'bad_request', 'Telemetry body must be JSON.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return kit.fail(res, 400, 'bad_request', 'Telemetry entry must be a JSON object.');
    }
    const line = `${redactSecrets(JSON.stringify({ serverAt: Date.now(), storyId: id, entry: parsed }), kit.secrets)}\n`;
    const addedBytes = Buffer.byteLength(line, 'utf8');
    const wrote = await serial(async () => {
      await mkdir(logDir(kit.dataDir), { recursive: true, mode: PRIVATE_DIR });
      let current = 0;
      try {
        const st = await lstat(file);
        if (!st.isFile()) return false;
        current = st.size;
      } catch { /* new file */ }
      if (current + addedBytes > MAX_TELEMETRY_FILE_BYTES) return false;
      await appendFile(file, line, { encoding: 'utf8', mode: PRIVATE_FILE });
      return true;
    });
    if (!wrote) return kit.fail(res, 413, 'too_large', 'The telemetry log for this story reached the 64 MB cap.');
    return kit.send(res, 200, { ok: true });
  }

  kit.fail(res, 405, 'bad_request', 'Method not allowed.');
}
