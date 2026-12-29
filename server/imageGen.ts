/**
 * Optional on-demand BYOK image generation proxy (`/api/generate-image`).
 * Never called automatically during gameplay; only triggered manually by the user in Story Studio or Gallery.
 * Supports OpenAI-compatible `/images/generations` endpoints (NanoGPT, OpenAI, or local Forge/Comfy bridges).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { validateEndpoint } from '../src/core/endpoint.ts';
import { MAX_MEDIA_BYTES, sniffImage } from '../src/core/media.ts';
import { redactSecrets } from './fsStore.ts';
import { PRIVATE_ENDPOINT } from './netGuard.ts';

export interface ImageGenKit {
  send(res: ServerResponse, status: number, body: unknown): void;
  fail(res: ServerResponse, status: number, code: string, message: string): void;
  originAllowed(req: IncomingMessage): boolean;
  readBody(req: IncomingMessage, max: number): Promise<string | null>;
  /** The key for an address, and anything else that service asks for. */
  credential(url: string, typedKey: string): Promise<{ key: string; headers?: Record<string, string> }>;
  isPassphrase(k: string): boolean;
  remoteBlocked(req: IncomingMessage, url: string): boolean | Promise<boolean>;
  /** Everything a provider's answer must not show. */
  secrets(): readonly (string | undefined)[];
  timeoutMs?: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const SIZES = new Set(['512x512', '512x768', '768x1024', '1024x1024', '1024x1536', '1536x1024']);
/** Cap raw JSON response (~12 MB base64 for 8 MB binary image + envelope overhead). */
const MAX_IMAGE_RESPONSE_BYTES = 14 * 1024 * 1024;
const MAX_B64_CHARS = Math.ceil((MAX_MEDIA_BYTES * 4) / 3) + 16;

async function readCappedText(res: Response, maxBytes: number): Promise<string | null> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await res.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** The reason a provider gave, in any of the shapes these APIs use. Empty when it gave none, for example with a web page. */
function reasonOf(text: string, secrets: readonly (string | undefined)[]): string {
  let said: unknown = /^\s*</.test(text) ? '' : text;
  try {
    const j: unknown = JSON.parse(text);
    const e = isObj(j) ? j.error ?? j.message ?? j.detail : j;
    said = isObj(e) ? e.message : e;
  } catch { /* plain text */ }
  return typeof said === 'string' ? redactSecrets(said.trim(), secrets).slice(0, 400) : '';
}

export async function imageGenRoute(req: IncomingMessage, res: ServerResponse, kit: ImageGenKit): Promise<void> {
  if (req.method !== 'POST') return kit.fail(res, 405, 'bad_request', 'Use POST.');
  if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  const raw = await kit.readBody(req, 32 * 1024);
  if (raw === null) return kit.fail(res, 413, 'payload_too_large', 'Request is too large.');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return kit.fail(res, 400, 'bad_request', 'Body is not valid JSON.'); }
  if (!isObj(parsed)) return kit.fail(res, 400, 'bad_request', 'Body must be an object.');

  const ep = typeof parsed.baseUrl === 'string' ? validateEndpoint(parsed.baseUrl) : { ok: false as const, reason: 'baseUrl is required.' };
  if (!ep.ok) return kit.fail(res, 400, 'invalid_endpoint', ep.reason);
  if (await kit.remoteBlocked(req, ep.url)) {
    return kit.fail(res, 403, 'forbidden', PRIVATE_ENDPOINT);
  }
  const typed = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
  if (typed && !/^[\x21-\x7e]{1,4096}$/.test(typed)) return kit.fail(res, 400, 'bad_request', 'The API key contains invalid characters.');
  const { key, headers } = await kit.credential(ep.url, typed);
  if (key && kit.isPassphrase(key)) return kit.fail(res, 400, 'invalid_key', 'Use your image provider API key, not the SillyNexus access passphrase.');

  const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim().slice(0, 4000) : '';
  const model = typeof parsed.model === 'string' ? parsed.model.trim().slice(0, 200) : '';
  const size = typeof parsed.size === 'string' && SIZES.has(parsed.size) ? parsed.size : '1024x1536';
  if (!prompt || !model) return kit.fail(res, 400, 'bad_request', 'Both prompt and image model ID are required.');

  const ac = new AbortController();
  // Large models need minutes for one image.
  const timer = setTimeout(() => ac.abort(), kit.timeoutMs ?? 300_000);
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });

  const ask = async (extra: object): Promise<{ status: number; text: string | null }> => {
    const up = await fetch(`${ep.url}/images/generations`, {
      method: 'POST',
      redirect: 'manual',
      signal: ac.signal,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...headers,
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ model, prompt, n: 1, size, ...extra }),
    });
    return { status: up.status, text: await readCappedText(up, MAX_IMAGE_RESPONSE_BYTES) };
  };

  try {
    let { status, text } = await ask({ response_format: 'b64_json' });
    // Some models always answer with the image itself, and refuse to be asked for it.
    if (status === 400 && text?.includes('response_format')) ({ status, text } = await ask({}));
    if (status >= 300 && status < 400) {
      return kit.fail(res, 502, 'redirect_blocked', 'The image provider redirected the request; redirects are blocked.');
    }
    if (text === null) {
      return kit.fail(res, 502, 'too_large', 'Image provider response exceeded the 14 MB safety limit.');
    }
    if (status < 200 || status >= 300) {
      const reason = reasonOf(text, [key, ...kit.secrets()]);
      return kit.fail(res, 502, 'upstream_error', reason ? `The image provider refused (HTTP ${status}): ${reason}` : `The image provider returned HTTP ${status} without a reason. Try again later, or choose another image model.`);
    }
    let json: unknown;
    try { json = JSON.parse(text); } catch { return kit.fail(res, 502, 'bad_upstream_response', 'Image provider returned non-JSON.'); }
    const first = isObj(json) && Array.isArray(json.data) && isObj(json.data[0]) ? json.data[0] : null;
    const b64 = typeof first?.b64_json === 'string' ? first.b64_json : null;
    if (!b64) {
      return kit.fail(res, 502, 'bad_upstream_response', 'Image provider did not return base64 image data (b64_json).');
    }
    if (b64.length > MAX_B64_CHARS) return kit.fail(res, 502, 'too_large', 'Generated image exceeds 8 MB.');
    const bytes = new Uint8Array(Buffer.from(b64, 'base64'));
    if (bytes.length > MAX_MEDIA_BYTES) return kit.fail(res, 502, 'too_large', 'Generated image exceeds 8 MB.');
    const kind = sniffImage(bytes);
    if (!kind.ok) return kit.fail(res, 502, 'bad_upstream_response', kind.reason);
    return kit.send(res, 200, { ok: true, type: kind.type, data: Buffer.from(bytes).toString('base64') });
  } catch (e) {
    if (ac.signal.aborted) return kit.fail(res, 504, 'upstream_timeout', 'The image provider did not finish within 5 minutes. Try again, or choose a faster image model.');
    const why = e instanceof Error && e.cause instanceof Error ? (e.cause as NodeJS.ErrnoException).code : undefined;
    return kit.fail(res, 502, 'upstream_unreachable', `Could not reach the image provider${why ? ` (${why})` : ''}. Check its address and that it is running, then try again.`);
  } finally {
    clearTimeout(timer);
  }
}
