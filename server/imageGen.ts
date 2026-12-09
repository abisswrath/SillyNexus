/**
 * Optional on-demand BYOK image generation proxy (`/api/generate-image`).
 * Never called automatically during gameplay; only triggered manually by the user in Story Studio or Gallery.
 * Supports OpenAI-compatible `/images/generations` endpoints (NanoGPT, OpenAI, or local Forge/Comfy bridges).
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { validateEndpoint } from '../src/core/endpoint.ts';
import { MAX_MEDIA_BYTES, sniffImage } from '../src/core/media.ts';

export interface ImageGenKit {
  send(res: ServerResponse, status: number, body: unknown): void;
  fail(res: ServerResponse, status: number, code: string, message: string): void;
  originAllowed(req: IncomingMessage): boolean;
  readBody(req: IncomingMessage, max: number): Promise<string | null>;
  resolveKey(url: string, typedKey: string): string;
  isPassphrase(k: string): boolean;
  remoteBlocked(req: IncomingMessage, url: string): boolean;
  timeoutMs?: number;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const SIZES = new Set(['512x512', '512x768', '768x1024', '1024x1024', '1024x1536', '1536x1024']);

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
  if (kit.remoteBlocked(req, ep.url)) {
    return kit.fail(res, 403, 'forbidden', 'Private or local network endpoints cannot be called from another device unless saved on this computer.');
  }
  const typed = typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '';
  if (typed && !/^[\x21-\x7e]{1,4096}$/.test(typed)) return kit.fail(res, 400, 'bad_request', 'The API key contains invalid characters.');
  const key = kit.resolveKey(ep.url, typed);
  if (key && kit.isPassphrase(key)) return kit.fail(res, 400, 'invalid_key', 'Use your image provider API key, not the SillyNexus access passphrase.');

  const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim().slice(0, 4000) : '';
  const model = typeof parsed.model === 'string' ? parsed.model.trim().slice(0, 200) : '';
  const size = typeof parsed.size === 'string' && SIZES.has(parsed.size) ? parsed.size : '1024x1536';
  if (!prompt || !model) return kit.fail(res, 400, 'bad_request', 'Both prompt and image model ID are required.');

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), kit.timeoutMs ?? 90_000);
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });

  try {
    const up = await fetch(`${ep.url}/images/generations`, {
      method: 'POST',
      redirect: 'manual',
      signal: ac.signal,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        ...(key ? { authorization: `Bearer ${key}` } : {}),
      },
      body: JSON.stringify({ model, prompt, n: 1, size, response_format: 'b64_json' }),
    });
    if (up.status >= 300 && up.status < 400) {
      return kit.fail(res, 502, 'redirect_blocked', 'The image provider redirected the request; redirects are blocked.');
    }
    const text = await up.text();
    if (!up.ok) {
      return kit.fail(res, 502, 'upstream_error', `Image provider returned HTTP ${up.status}: ${text.slice(0, 240)}`);
    }
    let json: unknown;
    try { json = JSON.parse(text); } catch { return kit.fail(res, 502, 'bad_upstream_response', 'Image provider returned non-JSON.'); }
    const first = isObj(json) && Array.isArray(json.data) && isObj(json.data[0]) ? json.data[0] : null;
    const b64 = typeof first?.b64_json === 'string' ? first.b64_json : null;
    if (!b64) {
      return kit.fail(res, 502, 'bad_upstream_response', 'Image provider did not return base64 image data (b64_json).');
    }
    const bytes = new Uint8Array(Buffer.from(b64, 'base64'));
    if (bytes.length > MAX_MEDIA_BYTES) return kit.fail(res, 502, 'too_large', 'Generated image exceeds 8 MB.');
    const kind = sniffImage(bytes);
    if (!kind.ok) return kit.fail(res, 502, 'bad_upstream_response', kind.reason);
    return kit.send(res, 200, { ok: true, type: kind.type, data: b64 });
  } catch (e) {
    if (ac.signal.aborted) return kit.fail(res, 504, 'upstream_timeout', 'Image generation timed out or was cancelled.');
    return kit.fail(res, 502, 'upstream_unreachable', e instanceof Error ? e.message.slice(0, 200) : 'Could not reach the image provider.');
  } finally {
    clearTimeout(timer);
  }
}
