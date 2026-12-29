import { createServer as createHttp } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createReadStream, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { LookupFunction } from 'node:net';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { isOpenCode, isOpenCodeGo, isOpenRouter, localKeyApplies, OPENCODE_GO_BASE_URL, openCodeRoot, validateEndpoint } from '../src/core/endpoint.ts';
import {
  RateLimiter,
  SESSION_COOKIE,
  SessionStore,
  checkPassphrase,
  clearedCookie,
  fetchSiteOk,
  hostMatches,
  isDirectLocal,
  originMatches,
  readCookie,
  sessionCookie,
} from './auth.ts';
import type { CatalogResult } from '../src/core/models.ts';
import { DEFAULT_MAX_STORY_BYTES, LibraryStore, MAX_MEDIA_BLOB_BYTES } from './library.ts';
import { loadModelCatalog } from './models.ts';
import { loadModelProviders } from './providers.ts';
import { clientName, explainRefusal, OpenCodeModels, openCodeRequest } from './openCode.ts';
import type { OpenCodeAccount } from './openCodeAccount.ts';
import { OPENROUTER_CREDITS_ORIGIN, createCreditsClient } from './openrouterCredits.ts';
import { protectedPresetRoute } from './extraPrompt.ts';
import { characterLibraryRoute, plainCharacterLibraryRoute } from './characterLibrary.ts';
import { plainLibraryRoute } from './plainLibrary.ts';
import { finishCapture, labRoute, labStoryExists, MAX_LAB_CAPTURE_RAW_BYTES, noteDelta, parseLabTag, startCapture } from './lab.ts';
import { deleteStoryLog, telemetryRoute } from './telemetry.ts';
import { imageGenRoute } from './imageGen.ts';
import { McpManager, mcpRoute } from './mcp.ts';
import { webBrowserRoute } from './webBrowser.ts';
import { fileProblem, redactSecrets } from './fsStore.ts';
import { createPinnedLookup, isPrivateOrSpecialHost, normalizeHost, PRIVATE_ENDPOINT, resolvePublicAddresses } from './netGuard.ts';
import type { LabTag } from '../src/core/labTypes.ts';
import { OPENROUTER_TAG, PROVIDER_ID, allowedServiceTier, affordableOutput, providerErrorMessage, outputLimitOf, spendingLimitMessage, tooLongMessage, upstreamErrorCode } from '../src/core/providers.ts';
import { once } from 'node:events';
import { CompletionStreamError, MAX_DISPLAY_REASONING_CHARS, MAX_PASSBACK_REASONING, boundedReasoningNote, consumeCompletionStream, emptyCompletionError, plainReasoning, readableReasoning } from './stream.ts';
import { upstreamPost } from './transport.ts';
import { Replies, REPLY_ID_HEADER } from './replies.ts';
import type { ReplyLimits } from './replies.ts';
import { bufferedToolCalls, CompletionProtocolError, isWireToolCall } from '../src/core/stream.ts';
import { DEGENERATE_MESSAGE, DegenerateOutputError, checkComplete } from '../src/core/runaway.ts';
import type { GenerateErr, GenerateFrame, GenerationAccounting } from '../src/core/types.ts';
import { isReasoningEffort } from '../src/core/reasoning.ts';
import type { createUpdater } from './update.ts';
import type { RemoteControl } from './remote.ts';
export type Updater = ReturnType<typeof createUpdater>;

export interface AppOptions {
  distDir?: string;
  /** Catalogue, provider-list and credits requests only (default 15–20 s). Generation has no timer unless the generation* options below are set. */
  upstreamTimeoutMs?: number;
  /** Opt-in: longest wait for the provider's response headers. Off by default, so silent reasoning before the first byte is never cut. */
  generationHeadersTimeoutMs?: number;
  /** Opt-in: longest silence once the provider has answered (streamed or buffered body). Off by default. */
  generationIdleTimeoutMs?: number;
  /** Opt-in: hard cap on one generation, however active. Off by default. */
  generationMaxMs?: number;
  /** Test seam: replaces the native-http provider POST for generation. */
  generationTransport?: typeof upstreamPost;
  /** Test seam: how long a reply waits for a page that lost its connection, and how often a silent one is kept open. */
  replyLimits?: ReplyLimits;
  /** Dev mode: a function handling non-API requests (Vite middleware). */
  devHandler?: (req: IncomingMessage, res: ServerResponse, next: () => void) => void;
  /** Key from NANOGPT_API_KEY / .env.local. Only sent to NanoGPT hosts, and only when the client sends no key. */
  serverApiKey?: string;
  /** Test-only override of the hosts the server key may go to (also lifts the https requirement). */
  serverKeyHosts?: readonly string[];
  /** Extra accepted Host/Origin values (lowercase "host[:port]"), from SILLYNEXUS_ALLOWED_HOSTS. */
  allowedHosts?: readonly string[];
  /** When set, every /api/* route except health and login needs a session. */
  passphrase?: string;
  /** True when the user explicitly opted into passwordless remote hosting on a private network (SILLYNEXUS_NO_AUTH=on). */
  noAuth?: boolean;
  /** Refuse to hand stored stories to a page from before playthroughs, which would drop them when it saves. */
  requireCurrentClient?: boolean;
  /** Directory of the synced story library. Library routes are disabled when unset. */
  dataDir?: string;
  maxStoryBytes?: number;
  /** Per-story encrypted media quota in bytes (default 1 GiB) and the age before unreferenced blobs are collected; overridden by tests. */
  maxMediaBytes?: number;
  mediaGraceMs?: number;
  loginLimiter?: RateLimiter;
  /** Persists a NanoGPT key saved from the app (undefined removes it). Enables /api/server-key when set. */
  persistServerKey?: (key: string | undefined) => Promise<void>;
  /** Key from CUSTOM_API_KEY / .env.local for one other OpenAI-compatible endpoint. Sent only to exactly customBaseUrl, and only when the client sends no key. */
  customApiKey?: string;
  /** The normalized endpoint (CUSTOM_BASE_URL) the custom key belongs to. */
  customBaseUrl?: string;
  /** Model servers on this computer or its network that other devices may use too, by their exact address. */
  localModels?: readonly string[];
  persistLocalModels?: (urls: readonly string[]) => Promise<void>;
  /** Guided remote access (home network HTTPS, Tailscale); the route is disabled when unset. */
  remote?: RemoteControl;
  /** Self-update from GitHub releases; the update routes are disabled when unset. */
  updater?: Updater;
  /** The running app version, reported by /api/health. */
  version?: string;
  /** Persists a custom endpoint and its key (undefined removes both). Enables /api/server-key?provider=custom. */
  persistCustomKey?: (key: string | undefined, baseUrl: string | undefined) => Promise<void>;
  /** Key from OPENROUTER_API_KEY / .env.local (user-directed). Only sent to https://openrouter.ai, and only when the client sends no key. */
  openRouterApiKey?: string;
  /** Test-only override of the hosts the OpenRouter key may go to (also lifts the https requirement). */
  openRouterKeyHosts?: readonly string[];
  /** Persists an OpenRouter key saved from the app (undefined removes it). Enables /api/server-key?provider=openrouter. */
  persistOpenRouterKey?: (key: string | undefined) => Promise<void>;
  /** Key from OPENCODE_API_KEY / .env.local. Only sent to https://opencode.ai, and only when the client sends no key. */
  openCodeApiKey?: string;
  /** Test-only override of the hosts the OpenCode key may go to (also lifts the https requirement). */
  openCodeHosts?: readonly string[];
  /** Test-only override of the Go address whose usage limits are read. */
  openCodeGoUrl?: string;
  /** Persists an OpenCode key saved from the app (undefined removes it). Enables /api/server-key?provider=opencode. */
  persistOpenCodeKey?: (key: string | undefined) => Promise<void>;
  /** The OpenCode account signed in from the app. Used before the saved key, and only sent to OpenCode. Enables /api/opencode-account. */
  openCodeAccount?: OpenCodeAccount;
  /** What each OpenCode model takes; createApp fills it in. */
  openCodeModels?: OpenCodeModels;
  /** Management key from OPENROUTER_MANAGEMENT_KEY / .env.local. Only used for GET https://openrouter.ai/api/v1/credits; never for inference. */
  openRouterManagementKey?: string;
  /** Persists a management key saved from the app (undefined removes it). Enables /api/server-key?provider=openrouter-management. */
  persistOpenRouterManagementKey?: (key: string | undefined) => Promise<void>;
  /** Test-only override of https://openrouter.ai for the credits lookup. */
  openRouterCreditsOrigin?: string;
  /** Test-only override allowing loopback URLs in /api/web/* for local mock HTTP tests. */
  allowWebLoopback?: boolean;
  /** Opt-in: allow creating/scaffolding local stdio MCP servers from non-loopback authenticated clients. */
  allowRemoteMcpStdio?: boolean;
  /** Test-only override of the NanoGPT origin used for the balance lookup. */
  balanceOrigin?: string;
  /** Test-only override of https://api.nano-gpt.com for the per-model provider list. */
  providersOrigin?: string;
}

const SERVER_KEY = /^[\x21-\x7e]{8,4096}$/;
const NANOGPT_ORIGIN = 'https://nano-gpt.com';

const numOrNull = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

const PASSPHRASE_AS_KEY = 'That value is the SillyNexus access passphrase, not a provider API key. Use the key issued by the provider; the passphrase is never sent to a provider.';
/** A key equal to the app passphrase is a login-autofill mistake; it must never be stored or forwarded. */
function isPassphrase(opts: AppOptions, k: string | undefined): boolean {
  return !!opts.passphrase && !!k && k.trim() === opts.passphrase;
}

/** Every key this server holds. None may end up in a log or an answer. */
const savedSecrets = (opts: AppOptions): (string | undefined)[] => [
  opts.passphrase, opts.serverApiKey, opts.openRouterApiKey, opts.openCodeApiKey, opts.openRouterManagementKey, opts.customApiKey, ...(opts.openCodeAccount?.secrets() ?? []),
];

/** NanoGPT account balance and subscription state. The key never leaves the server. */
async function balanceRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions): Promise<void> {
  if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use POST.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const text = await readBody(req, 16 * 1024);
  if (text === null) return fail(res, 413, 'payload_too_large', 'Request body is too large.');
  let typed = '';
  try {
    const p = text ? (JSON.parse(text) as { apiKey?: unknown }) : {};
    if (typeof p.apiKey === 'string') typed = p.apiKey.trim();
  } catch {
    return fail(res, 400, 'bad_request', 'Body is not valid JSON.');
  }
  if (typed && !/^[\x21-\x7e]{1,4096}$/.test(typed)) return fail(res, 400, 'bad_request', 'The API key contains invalid characters.');
  const key = typed || opts.serverApiKey || '';
  if (!key) return fail(res, 400, 'no_key', 'No NanoGPT key is available.');
  if (isPassphrase(opts, key)) return fail(res, 400, 'invalid_key', PASSPHRASE_AS_KEY);
  const origin = opts.balanceOrigin ?? NANOGPT_ORIGIN;
  const get = async (path: string, init: RequestInit): Promise<Record<string, unknown> | null> => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 15_000);
    try {
      const r = await fetch(`${origin}${path}`, { ...init, redirect: 'manual', signal: ac.signal });
      if (!r.ok) {
        await r.body?.cancel().catch(() => undefined);
        return null;
      }
      const raw = await r.text();
      if (Buffer.byteLength(raw, 'utf8') > 512 * 1024) return null;
      const j: unknown = JSON.parse(raw);
      return isObj(j) ? j : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  };
  const [bal, sub] = await Promise.all([
    get('/api/check-balance', { method: 'POST', headers: { 'x-api-key': key, accept: 'application/json' } }),
    get('/api/subscription/v1/usage', { headers: { authorization: `Bearer ${key}`, accept: 'application/json' } }),
  ]);
  if (!bal) return fail(res, 502, 'upstream_error', 'NanoGPT did not return a balance for this key.');
  const weekly = isObj(sub?.weeklyInputTokens) ? sub.weeklyInputTokens : null;
  send(res, 200, {
    ok: true,
    usd: numOrNull(bal.usd_balance),
    usdSpendable: numOrNull(bal.usd_spendable_balance),
    usdPending: numOrNull(bal.usd_pending_usage),
    nano: numOrNull(bal.nano_balance),
    subscription: sub
      ? {
          active: sub.active === true,
          state: typeof sub.state === 'string' ? sub.state : null,
          weeklyUsed: numOrNull(weekly?.used),
          weeklyRemaining: numOrNull(weekly?.remaining),
        }
      : null,
  });
}

/** The saved custom key applies only to the exact endpoint it was saved with. */
export function customKeyApplies(url: string, opts: Pick<AppOptions, 'customApiKey' | 'customBaseUrl'>): boolean {
  if (!opts.customApiKey || !opts.customBaseUrl) return false;
  const saved = validateEndpoint(opts.customBaseUrl);
  return saved.ok && saved.url === url;
}

async function customKeyRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions, store: LibraryStore | null): Promise<void> {
  const persist = opts.persistCustomKey;
  if (!persist) return fail(res, 404, 'bad_request', 'Saving a key is not enabled on this server.');
  if (req.method !== 'PUT' && req.method !== 'DELETE') return fail(res, 405, 'bad_request', 'Use PUT or DELETE.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  if (!opts.passphrase && !isDirectLocal(req)) return fail(res, 403, 'forbidden', 'Set a passphrase or open SillyNexus on this computer to manage keys.');
  if (req.method === 'DELETE') {
    await persist(undefined, undefined);
    opts.customApiKey = undefined;
    opts.customBaseUrl = undefined;
    return send(res, 200, { ok: true, customKeyUrl: null });
  }
  const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  const text = await readBody(req, 16 * 1024);
  if (text === null) return fail(res, 413, 'payload_too_large', 'Request body is too large.');
  let body: { apiKey?: unknown; baseUrl?: unknown } = {};
  try { body = JSON.parse(text) as typeof body; } catch { body = {}; }
  const ep = typeof body.baseUrl === 'string' ? validateEndpoint(body.baseUrl) : { ok: false as const, reason: 'An endpoint URL is required.' };
  if (!ep.ok) return fail(res, 400, 'invalid_endpoint', ep.reason);
  if (localKeyApplies(ep.url, opts.serverKeyHosts, !opts.serverKeyHosts) || isOpenRouter(ep.url, opts.openRouterKeyHosts, !opts.openRouterKeyHosts) || isOpenCode(ep.url, opts.openCodeHosts, !opts.openCodeHosts)) {
    return fail(res, 400, 'invalid_endpoint', 'Choose the NanoGPT, OpenRouter or OpenCode provider to save a key for that service.');
  }
  const key = body.apiKey;
  if (typeof key !== 'string' || !SERVER_KEY.test(key.trim())) return fail(res, 400, 'invalid_key', 'That does not look like an API key.');
  const k = key.trim();
  if (isPassphrase(opts, k)) return fail(res, 400, 'invalid_key', PASSPHRASE_AS_KEY);
  await persist(k, ep.url);
  opts.customApiKey = k;
  opts.customBaseUrl = ep.url;
  store?.addSecret(k);
  send(res, 200, { ok: true, customKeyUrl: ep.url });
}

async function remoteRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions, sessions: SessionStore): Promise<void> {
  const remote = opts.remote;
  if (!remote) return fail(res, 404, 'bad_request', 'Remote access setup is not available on this server.');
  // Without a passphrase only direct requests from this computer (not proxied or LAN devices, even in noAuth mode) may administer hosting.
  if (!opts.passphrase && !isDirectLocal(req)) return fail(res, 403, 'forbidden', 'Open SillyNexus on the computer that runs it to set up other devices.');
  if (req.method === 'GET') {
    if (!readAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    return send(res, 200, { ok: true, ...(await remote.status()) });
  }
  if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use GET or POST.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const text = await readBody(req, 16 * 1024);
  if (text === null) return fail(res, 413, 'payload_too_large', 'Request body is too large.');
  let body: Record<string, unknown>;
  try {
    const parsed: unknown = text ? JSON.parse(text) : {};
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    body = parsed as Record<string, unknown>;
  } catch {
    return fail(res, 400, 'bad_request', 'Invalid request.');
  }
  const bool = (v: unknown) => (typeof v === 'boolean' ? v : undefined);
  const r = await remote.apply({
    lan: bool(body.lan),
    tailscale: bool(body.tailscale),
    lanPort: typeof body.lanPort === 'number' ? body.lanPort : undefined,
    passphrase: typeof body.passphrase === 'string' ? body.passphrase : undefined,
    noAuth: bool(body.noAuth),
    clearPassphrase: bool(body.clearPassphrase),
  });
  if (r.ok && (typeof body.passphrase === 'string' || body.clearPassphrase === true)) await sessions.forgetSaved();
  return r.ok ? send(res, 200, r) : fail(res, r.status, r.code, r.message, r.enableUrl ? { enableUrl: r.enableUrl } : {});
}

async function updateRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions): Promise<void> {
  const updater = opts.updater;
  if (!updater) return fail(res, 404, 'bad_request', 'Updates are turned off on this server.');
  if (req.method === 'GET') {
    if (!readAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    const force = new URL(req.url ?? '/', 'http://x').searchParams.get('force') === '1';
    const r = await updater.check(force);
    return r.ok ? send(res, 200, r) : fail(res, 502, r.code, r.message);
  }
  if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use GET or POST.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  // Without a passphrase only direct requests from this machine may install an update.
  if (!opts.passphrase && !isDirectLocal(req)) return fail(res, 403, 'forbidden', 'Set a passphrase or open SillyNexus on this computer to install updates.');
  const r = await updater.install();
  return r.ok ? send(res, 200, r) : fail(res, r.code === 'update_unavailable' ? 409 : 500, r.code, r.message);
}

async function serverKeyRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions, store: LibraryStore | null, credits: ReturnType<typeof createCreditsClient>): Promise<void> {
  const provider = new URL(req.url ?? '/', 'http://x').searchParams.get('provider');
  if (provider === 'custom') return customKeyRoute(req, res, opts, store);
  const management = provider === 'openrouter-management';
  const openRouter = provider === 'openrouter';
  const openCode = provider === 'opencode';
  const persist = management ? opts.persistOpenRouterManagementKey : openRouter ? opts.persistOpenRouterKey : openCode ? opts.persistOpenCodeKey : opts.persistServerKey;
  const flag = management ? 'openRouterManagementKey' : openRouter ? 'openRouterKey' : openCode ? 'openCodeKey' : 'serverKey';
  const assign = (k: string | undefined) => {
    if (management) {
      if (opts.openRouterManagementKey && opts.openRouterManagementKey !== k) credits.forget(opts.openRouterManagementKey);
      opts.openRouterManagementKey = k;
    } else if (openRouter) opts.openRouterApiKey = k;
    else if (openCode) opts.openCodeApiKey = k;
    else opts.serverApiKey = k;
  };
  if (!persist) return fail(res, 404, 'bad_request', 'Saving a key is not enabled on this server.');
  if (req.method !== 'PUT' && req.method !== 'DELETE') return fail(res, 405, 'bad_request', 'Use PUT or DELETE.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  // Without a passphrase only direct requests from this machine may change the key.
  if (!opts.passphrase && !isDirectLocal(req)) return fail(res, 403, 'forbidden', 'Set a passphrase or open SillyNexus on this computer to manage keys.');
  if (req.method === 'DELETE') {
    await persist(undefined);
    assign(undefined);
    return send(res, 200, { ok: true, [flag]: false });
  }
  const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  const text = await readBody(req, 16 * 1024);
  if (text === null) return fail(res, 413, 'payload_too_large', 'Request body is too large.');
  let key: unknown;
  try {
    key = (JSON.parse(text) as { apiKey?: unknown }).apiKey;
  } catch {
    key = undefined;
  }
  if (typeof key !== 'string' || !SERVER_KEY.test(key.trim())) return fail(res, 400, 'invalid_key', 'That does not look like an API key.');
  const k = key.trim();
  if (isPassphrase(opts, k)) return fail(res, 400, 'invalid_key', PASSPHRASE_AS_KEY);
  await persist(k);
  assign(k);
  store?.addSecret(k);
  send(res, 200, { ok: true, [flag]: true });
}

interface OpenCodeKey { key: string; headers: Record<string, string>; account: boolean }
const OPENCODE_ENDED = 'OpenCode ended your sign-in. Sign in again in Settings → Connection.';
const OPENCODE_NO_KEY = 'Sign in with your OpenCode account in Settings → Connection, or save an OpenCode API key there.';

/** Who asks at OpenCode: the key typed for this visit, else the signed-in account, else the saved key. Throws when the sign-in cannot be renewed. */
async function openCodeKey(opts: AppOptions, typed: string, refused?: string): Promise<OpenCodeKey> {
  const account = typed ? null : await opts.openCodeAccount?.credential(refused);
  return account ? { ...account, account: true } : { key: typed || opts.openCodeApiKey || '', headers: {}, account: false };
}

/** Another way in after OpenCode refused a sign-in, which can be renewed or ended elsewhere at any time. Null when there is none. */
async function openCodeAgain(opts: AppOptions, refused: OpenCodeKey | null): Promise<OpenCodeKey | null> {
  if (!refused?.account) return null;
  const next = await openCodeKey(opts, '', refused.key);
  return next.key && next.key !== refused.key ? next : null;
}

/** GET: who is signed in to OpenCode. POST: start a sign-in. DELETE: disconnect, or with ?pending=1 only stop waiting for the approval. */
async function openCodeAccountRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions): Promise<void> {
  const account = opts.openCodeAccount;
  if (!account) return fail(res, 404, 'bad_request', 'Signing in to OpenCode is not enabled on this server.');
  // Without a passphrase only direct requests from this machine may change who pays, as with saved keys.
  const manage = !!opts.passphrase || isDirectLocal(req);
  const answer = async () => {
    const s = await account.status();
    send(res, 200, { ok: true, manage, ...s, ...(manage ? {} : { email: null, signIn: null }) });
  };
  if (req.method === 'GET') return readAllowed(req, opts) ? answer() : fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  if (req.method !== 'POST' && req.method !== 'DELETE') return fail(res, 405, 'bad_request', 'Use GET, POST or DELETE.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  if (!manage) return fail(res, 403, 'forbidden', 'Set a passphrase or open SillyNexus on this computer to connect an account.');
  if (req.method === 'POST') {
    const r = await account.start();
    return r.ok ? answer() : fail(res, 502, 'upstream_error', r.message);
  }
  if (new URL(req.url ?? '/', 'http://x').searchParams.get('pending') === '1') {
    account.cancel();
    return answer();
  }
  const told = await account.disconnect();
  send(res, 200, { ok: true, told });
}

/** How much of an OpenCode Go subscription is used. Reads the limits only; it never calls a model. */
async function openCodeUsageRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions): Promise<void> {
  if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use POST.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const text = await readBody(req, 16 * 1024);
  let typed = '';
  try {
    const p: unknown = text ? JSON.parse(text) : {};
    if (isObj(p) && typeof p.apiKey === 'string') typed = p.apiKey.trim();
  } catch {
    return fail(res, 400, 'bad_request', 'Body is not valid JSON.');
  }
  if (typed && !/^[\x21-\x7e]{1,4096}$/.test(typed)) return fail(res, 400, 'bad_request', 'The API key contains invalid characters.');
  const ask = async (k: OpenCodeKey) => {
    const r = await fetch(`${openCodeRoot(opts.openCodeGoUrl ?? OPENCODE_GO_BASE_URL)}/usage`, {
      headers: { ...k.headers, authorization: `Bearer ${k.key}`, accept: 'application/json', 'user-agent': clientName(opts.version) }, redirect: 'manual', signal: AbortSignal.timeout(opts.upstreamTimeoutMs ?? 15_000),
    });
    return { k, status: r.status, raw: (await r.text()).slice(0, 64 * 1024), retryAfter: r.headers.get('retry-after') };
  };
  let r: Awaited<ReturnType<typeof ask>>;
  try {
    const k = await openCodeKey(opts, typed);
    if (!k.key) return fail(res, 400, 'no_key', OPENCODE_NO_KEY);
    if (isPassphrase(opts, k.key)) return fail(res, 400, 'invalid_key', PASSPHRASE_AS_KEY);
    r = await ask(k);
    const again = r.status === 401 ? await openCodeAgain(opts, k) : null;
    if (again) r = await ask(again);
  } catch (e) {
    return fail(res, 502, 'upstream_unreachable', e instanceof Error && e.message.includes('sign-in') ? e.message : 'Could not reach OpenCode.');
  }
  // An upstream refusal is a 502 here, so it never signs the app out.
  if (r.status !== 200) {
    return fail(res, 502, 'upstream_error', r.status === 401 && r.k.account ? OPENCODE_ENDED : explainRefusal(r.status, r.raw, r.retryAfter, [r.k.key, ...savedSecrets(opts)]) ?? `OpenCode returned HTTP ${r.status}.`);
  }
  let usage: unknown;
  try { usage = (JSON.parse(r.raw) as { usage?: unknown }).usage; } catch { usage = null; }
  if (!isObj(usage)) return fail(res, 502, 'bad_upstream_response', 'OpenCode returned an unexpected usage report.');
  const all = usage;
  const meter = (name: string) => {
    const m = isObj(all[name]) ? all[name] : {};
    return { percent: numOrNull(m.percent), limited: m.status === 'rate-limited', resetsAt: typeof m.resetsAt === 'string' && !Number.isNaN(Date.parse(m.resetsAt)) ? m.resetsAt : null };
  };
  const { plan, workspace } = r.k.account && opts.openCodeAccount ? opts.openCodeAccount : { plan: null, workspace: null };
  send(res, 200, { ok: true, rolling: meter('rolling'), weekly: meter('weekly'), monthly: meter('monthly'), plan, workspace });
}

/** OpenRouter account credits, read with the management key only. Upstream auth failures are 502, so the app is never signed out by them. */
async function creditsRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions, credits: ReturnType<typeof createCreditsClient>): Promise<void> {
  if (req.method !== 'GET') return fail(res, 405, 'bad_request', 'Use GET.');
  if (!readAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const key = opts.openRouterManagementKey;
  if (!key) return fail(res, 400, 'no_key', 'No OpenRouter management key is saved on this server.');
  if (isPassphrase(opts, key)) return fail(res, 400, 'invalid_key', PASSPHRASE_AS_KEY);
  const r = await credits.get(key);
  if (res.destroyed) return;
  if (!r.ok) return fail(res, r.status, r.code, r.message, r.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: r.retryAfterSeconds });
  send(res, 200, { ok: true, totalCredits: r.totalCredits, totalUsage: r.totalUsage, remaining: r.remaining }, { 'cache-control': 'no-store' });
}

const MAX_BODY = 2 * 1024 * 1024;
const MAX_GENERATION_WITH_REPLAY = 32 * 1024 * 1024;
const MAX_UPSTREAM = 64 * 1024 * 1024;
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.map': 'application/json',
  '.ico': 'image/x-icon',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};
const CSP =
  // blob: in connect-src only lets the page read object URLs it created itself (image sizes for the gallery's storage meter).
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  if (res.headersSent) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...extra,
  });
  res.end(text);
}

function fail(res: ServerResponse, status: number, code: string, message: string, extra: Record<string, unknown> = {}, accounting?: GenerationAccounting): void {
  send(res, status, { ok: false, error: { code, message, ...extra }, ...(accounting ? { accounting } : {}) });
}

function hostAllowed(req: IncomingMessage, opts: AppOptions): boolean {
  const secure = Boolean((req.socket as { encrypted?: boolean }).encrypted);
  return hostMatches(req.headers.host, req.socket.localPort, opts.allowedHosts ?? [], secure);
}

function originAllowed(req: IncomingMessage, opts: AppOptions): boolean {
  return originMatches(req, opts.allowedHosts ?? []);
}

/** Reads GETs: browsers omit Origin on same-origin GET, so rely on Sec-Fetch-Site and any Origin present. */
function readAllowed(req: IncomingMessage, opts: AppOptions): boolean {
  if (!fetchSiteOk(req)) return false;
  return req.headers.origin === undefined || originAllowed(req, opts);
}

function scrub(text: string, key: string): string {
  return redactSecrets(text, [key]).slice(0, 500);
}

async function readBody(req: IncomingMessage, max = MAX_BODY): Promise<string | null> {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > max) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) return null;
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const ALLOWED_BODY_KEYS = new Set([
  'model', 'messages', 'temperature', 'top_p', 'min_p', 'max_tokens', 'include_usage', 'stream', 'stream_options',
  'reasoning', 'reasoning_effort', 'provider', 'service_tier', 'tools', 'session_id', 'prompt_cache_key',
]);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const onlyKeys = (r: Record<string, unknown>, keys: string[]) => Object.keys(r).every((k) => keys.includes(k));
const hasTools = (b: Record<string, unknown>) => Array.isArray(b.tools) && b.tools.length > 0;
const toolName = /^[A-Za-z0-9_-]{1,64}$/;
const CACHE_KEY_RE = /^[\x21-\x7e]{1,256}$/;

/** localhost, 127.0.0.1 and [::1] are the same computer, and people write any of them. */
const sameServer = (url: string) => url.replace(/^(https?:\/\/)(?:127\.0\.0\.1|\[::1\])(?=[:/]|$)/, '$1localhost');
const isShared = (url: string, opts: AppOptions) => !!opts.localModels?.some((m) => sameServer(m) === sameServer(url));

/** A model server that answered on this computer may be used from its other devices too. Everything else on its network stays out of their reach. */
function shareLocalModel(req: IncomingMessage, url: string, opts: AppOptions): void {
  if (!isDirectLocal(req) || !isPrivateOrSpecialHost(new URL(url).hostname) || isShared(url, opts)) return;
  opts.localModels = [...(opts.localModels ?? []), url].slice(-8);
  opts.persistLocalModels?.(opts.localModels).catch((e: unknown) => console.error(`Could not save the address of this model for your other devices: ${String(e)}`));
}

async function remoteEndpointAccess(req: IncomingMessage, targetUrl: string, opts: AppOptions): Promise<{ blocked: boolean; lookup?: LookupFunction }> {
  if (isDirectLocal(req)) return { blocked: false };
  if (customKeyApplies(targetUrl, opts) || isShared(targetUrl, opts)) return { blocked: false };
  try {
    const u = new URL(targetUrl);
    if (opts.customBaseUrl) {
      const saved = validateEndpoint(opts.customBaseUrl);
      if (saved.ok && saved.url === targetUrl) return { blocked: false };
    }
    const host = normalizeHost(u.hostname);
    if (isPrivateOrSpecialHost(host)) return { blocked: true };
    // Fail closed on DNS lookup failure or private IP resolution, and return a pinned lookup for the TCP socket.
    try {
      const addrs = await resolvePublicAddresses(host);
      return { blocked: false, lookup: createPinnedLookup(addrs) };
    } catch {
      return { blocked: true };
    }
  } catch {
    return { blocked: true };
  }
}

async function remoteEndpointBlocked(req: IncomingMessage, targetUrl: string, opts: AppOptions): Promise<boolean> {
  return (await remoteEndpointAccess(req, targetUrl, opts)).blocked;
}

export const MAX_TOOLS = 32;

function validateTools(tools: unknown): string | null {
  if (!Array.isArray(tools) || tools.length > MAX_TOOLS) return `tools must be an array of at most ${MAX_TOOLS} functions`;
  for (const t of tools) {
    if (!isObj(t) || !onlyKeys(t, ['type', 'function']) || t.type !== 'function' || !isObj(t.function)
        || !onlyKeys(t.function, ['name', 'description', 'parameters']) || typeof t.function.name !== 'string'
        || !toolName.test(t.function.name) || typeof t.function.description !== 'string' || !isObj(t.function.parameters)) return 'invalid function schema in tools';
    try {
      if (Buffer.byteLength(JSON.stringify(t)) > 16 * 1024) return 'each tool schema must be at most 16 KiB';
    } catch { return 'tool schema is too deeply nested'; }
  }
  return null;
}

function validateMessage(m: unknown, tools: boolean): string | null {
  if (!isObj(m)) return 'invalid message';
  if (tools && m.role === 'tool') {
    if (!onlyKeys(m, ['role', 'tool_call_id', 'content'])) return 'invalid tool message fields';
    if (typeof m.tool_call_id !== 'string' || !m.tool_call_id.trim()) return 'tool messages require a tool_call_id';
    return typeof m.content === 'string' ? null : 'tool message content must be a string';
  }
  if (tools && m.role === 'assistant' && m.tool_calls !== undefined) {
    if (!onlyKeys(m, ['role', 'content', 'tool_calls', 'reasoning', 'reasoning_content', 'reasoning_details'])) return 'invalid assistant message fields';
    if (typeof m.content !== 'string') return 'assistant content must be a string';
    if (m.reasoning !== undefined && typeof m.reasoning !== 'string') return 'assistant reasoning must be a string';
    if (m.reasoning_content !== undefined && typeof m.reasoning_content !== 'string') return 'assistant reasoning_content must be a string';
    if (m.reasoning_details !== undefined && !Array.isArray(m.reasoning_details)) return 'assistant reasoning_details must be an array';
    if (!Array.isArray(m.tool_calls) || !m.tool_calls.length) return 'assistant tool_calls must be a nonempty array';
    for (const c of m.tool_calls) {
      if (!isObj(c) || !onlyKeys(c, ['id', 'type', 'function']) || !isWireToolCall(c) || !c.id.trim()
          || !onlyKeys(c.function, ['name', 'arguments']) || !toolName.test(c.function.name)) return 'invalid assistant tool call (expected id, function type, name and string arguments)';
    }
    return null;
  }
  if (m.role !== 'system' && m.role !== 'user' && m.role !== 'assistant') return 'invalid message role';
  if (!onlyKeys(m, ['role', 'content'])) return 'invalid message fields';
  return typeof m.content === 'string' ? null : 'message content must be a string';
}
function validOpenRouterRouting(p: unknown, tools: boolean): boolean {
  if (!isObj(p) || !onlyKeys(p, ['only', 'allow_fallbacks', 'require_parameters'])) return false;
  if (p.require_parameters !== undefined && (!tools || p.require_parameters !== true)) return false;
  if (p.only === undefined && p.allow_fallbacks === undefined) return p.require_parameters === true;
  return p.allow_fallbacks === false && Array.isArray(p.only) && p.only.length === 1 && typeof p.only[0] === 'string' && OPENROUTER_TAG.test(p.only[0]);
}
function validateBody(b: unknown, nanoGpt = false, openRouter = false): string | null {
  if (!isObj(b)) return 'body must be an object';
  const o = b;
  const tools = hasTools(o);
  if (o.service_tier !== undefined && !allowedServiceTier(o.service_tier, openRouter ? 'openrouter' : nanoGpt ? 'nanogpt' : null)) return 'unsupported service tier for this endpoint';
  if (o.provider !== undefined) {
    if (typeof o.provider === 'string') {
      if (!PROVIDER_ID.test(o.provider)) return 'invalid provider';
      if (!nanoGpt) return 'provider selection is available only on NanoGPT';
    } else {
      if (!validOpenRouterRouting(o.provider, tools)) return 'invalid provider';
      if (!openRouter) return 'provider routing is available only on OpenRouter';
    }
  }
  for (const k of Object.keys(o)) if (!ALLOWED_BODY_KEYS.has(k) && !(tools && k === 'tool_choice')) return `unsupported field "${k}"`;
  if (o.tools !== undefined) {
    const bad = validateTools(o.tools);
    if (bad) return bad;
  }
  if (o.tool_choice !== undefined && o.tool_choice !== 'auto' && o.tool_choice !== 'none') return 'tool_choice must be "auto" or "none"';
  if (tools && openRouter && (!isObj(o.provider) || o.provider.require_parameters !== true)) return 'tools on OpenRouter require provider.require_parameters: true';
  if (typeof o.model !== 'string' || !o.model.trim() || o.model.length > 200) return 'model is required';
  if (!Array.isArray(o.messages) || o.messages.length === 0 || o.messages.length > 5000) return 'messages are required';
  for (const m of o.messages) {
    const bad = validateMessage(m, tools);
    if (bad) return bad;
  }
  if (o.temperature !== undefined && (typeof o.temperature !== 'number' || !Number.isFinite(o.temperature))) return 'invalid temperature';
  for (const k of ['top_p', 'min_p']) if (o[k] !== undefined && !(typeof o[k] === 'number' && o[k] >= 0 && o[k] <= 1)) return `invalid ${k}`;
  if (o.max_tokens !== undefined && (!Number.isInteger(o.max_tokens) || (o.max_tokens as number) <= 0)) return 'invalid max_tokens';
  if (o.include_usage !== undefined && typeof o.include_usage !== 'boolean') return 'include_usage must be a boolean';
  if (o.stream !== undefined && typeof o.stream !== 'boolean') return 'stream must be a boolean';
  if (o.stream_options !== undefined && (!isObj(o.stream_options) || !onlyKeys(o.stream_options, ['include_usage']) || typeof o.stream_options.include_usage !== 'boolean' || o.stream !== true)) return 'invalid stream_options';
  if (o.reasoning_effort !== undefined && !isReasoningEffort(o.reasoning_effort)) return 'invalid reasoning_effort';
  if (o.reasoning !== undefined) {
    if (!isObj(o.reasoning) || !onlyKeys(o.reasoning, ['enabled', 'effort'])) return 'invalid reasoning';
    if (o.reasoning.enabled !== undefined && typeof o.reasoning.enabled !== 'boolean') return 'invalid reasoning.enabled';
    if (o.reasoning.effort !== undefined && !isReasoningEffort(o.reasoning.effort)) return 'invalid reasoning.effort';
  }
  if (o.session_id !== undefined && (typeof o.session_id !== 'string' || !CACHE_KEY_RE.test(o.session_id))) return 'invalid session_id';
  if (o.prompt_cache_key !== undefined && (typeof o.prompt_cache_key !== 'string' || !CACHE_KEY_RE.test(o.prompt_cache_key))) return 'invalid prompt_cache_key';
  return null;
}

async function modelsRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions): Promise<void> {
  if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use POST.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  if ((req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  }
  const text = await readBody(req, 16 * 1024);
  if (text === null) return fail(res, 413, 'payload_too_large', 'Request body is too large.');
  let value: unknown;
  try { value = JSON.parse(text); } catch { return fail(res, 400, 'bad_request', 'Body is not valid JSON.'); }
  if (!isObj(value) || typeof value.baseUrl !== 'string' || (value.apiKey !== undefined && typeof value.apiKey !== 'string')) {
    return fail(res, 400, 'bad_request', 'An endpoint and an optional text API key are required.');
  }
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  if (typeof value.apiKey === 'string' && isPassphrase(opts, value.apiKey)) return fail(res, 400, 'invalid_key', PASSPHRASE_AS_KEY);
  const checkEp = validateEndpoint(value.baseUrl);
  if (checkEp.ok && await remoteEndpointBlocked(req, checkEp.url, opts)) {
    return fail(res, 403, 'forbidden', PRIVATE_ENDPOINT);
  }
  const typed = typeof value.apiKey === 'string' ? value.apiKey : '';
  const onOpenCode = checkEp.ok && isOpenCode(checkEp.url, opts.openCodeHosts, !opts.openCodeHosts);
  const load = (k: OpenCodeKey | null) => loadModelCatalog(checkEp.ok ? checkEp.url : String(value.baseUrl), typed, {
    serverApiKey: isPassphrase(opts, opts.serverApiKey) ? undefined : opts.serverApiKey,
    serverKeyHosts: opts.serverKeyHosts,
    openRouterApiKey: isPassphrase(opts, opts.openRouterApiKey) ? undefined : opts.openRouterApiKey,
    openRouterKeyHosts: opts.openRouterKeyHosts,
    ...(k ? { openCode: { ...k, name: clientName(opts.version) } } : {}),
    customApiKey: isPassphrase(opts, opts.customApiKey) ? undefined : opts.customApiKey,
    customBaseUrl: opts.customBaseUrl,
    timeoutMs: opts.upstreamTimeoutMs,
  }, ac.signal);
  let k: OpenCodeKey | null = null;
  let result: CatalogResult;
  try {
    if (onOpenCode) k = await openCodeKey(opts, typed);
    if (k && isPassphrase(opts, k.key)) k = { ...k, key: '' };
    result = await load(k);
    const again = !result.ok && result.code === 'unauthorized' ? await openCodeAgain(opts, k) : null;
    if (again) result = await load(again);
  } catch (e) {
    result = { ok: false, code: 'unreachable', message: e instanceof Error ? e.message : 'Could not reach OpenCode.' };
  }
  if (result.ok && checkEp.ok) shareLocalModel(req, checkEp.url, opts);
  // An empty list means the workspace has no plan at all, not that its settings leave everything out.
  if (result.ok && k?.key && checkEp.ok && result.catalog.models.length) {
    const blocked = await opts.openCodeModels?.missing(openCodeRoot(checkEp.url), result.catalog.models.map((m) => m.id));
    if (blocked?.length) result.catalog.blocked = blocked;
  }
  if (!res.destroyed) send(res, result.ok ? 200 : result.code === 'invalid_endpoint' ? 400 : 502, result);
}

async function providersRoute(req: IncomingMessage, res: ServerResponse, opts: AppOptions): Promise<void> {
  if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use POST.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  if ((req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase() !== 'application/json') {
    return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  }
  const text = await readBody(req, 16 * 1024);
  if (text === null) return fail(res, 413, 'payload_too_large', 'Request body is too large.');
  let value: unknown;
  try { value = JSON.parse(text); } catch { return fail(res, 400, 'bad_request', 'Body is not valid JSON.'); }
  if (!isObj(value) || typeof value.baseUrl !== 'string' || typeof value.model !== 'string' || (value.apiKey !== undefined && typeof value.apiKey !== 'string')) {
    return fail(res, 400, 'bad_request', 'An endpoint and a model ID are required.');
  }
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });
  const key = isOpenRouter(value.baseUrl) ? (typeof value.apiKey === 'string' && value.apiKey ? value.apiKey : opts.openRouterApiKey) : undefined;
  if (key && (isPassphrase(opts, key) || key === opts.openRouterManagementKey)) return fail(res, 400, 'invalid_key', 'Use a regular inference key for model telemetry.');
  const result = await loadModelProviders(value.baseUrl, value.model, {
    openRouterApiKey: key,
    origin: opts.providersOrigin,
    serverKeyHosts: opts.serverKeyHosts,
    timeoutMs: opts.upstreamTimeoutMs,
  }, ac.signal);
  if (!res.destroyed) send(res, result.ok ? 200 : result.code === 'invalid_endpoint' || result.code === 'not_nanogpt' ? 400 : 502, result);
}

async function generate(req: IncomingMessage, res: ServerResponse, opts: AppOptions): Promise<void> {
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  // A tool continuation can contain prior rounds' exact reasoning. Catalogue/other routes keep their smaller limits.
  const text = await readBody(req, MAX_GENERATION_WITH_REPLAY);
  if (text === null) return fail(res, 413, 'payload_too_large', 'Request body is too large.');
  // From here on, a reply that is stopped is never sent, even while a sign-in is being renewed.
  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) ac.abort('client');
  });
  let parsed: Record<string, unknown>;
  try {
    const p: unknown = JSON.parse(text);
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('shape');
    parsed = p as Record<string, unknown>;
  } catch {
    return fail(res, 400, 'bad_request', 'Body is not valid JSON.');
  }
  if (Buffer.byteLength(text) > MAX_BODY) {
    const b = parsed.body;
    if (!isObj(b) || !hasTools(b) || !Array.isArray(b.messages)) return fail(res, 413, 'payload_too_large', 'Request body is too large.');
    const messages = b.messages.map((m: unknown) => {
      if (!isObj(m) || m.role !== 'assistant' || !Array.isArray(m.tool_calls)) return m;
      const { reasoning: _plain, reasoning_content: _native, reasoning_details: _details, ...withoutReplay } = m;
      return withoutReplay;
    });
    if (Buffer.byteLength(JSON.stringify({ ...parsed, body: { ...b, messages } })) > MAX_BODY) {
      return fail(res, 413, 'payload_too_large', 'Request body is too large even without function-round reasoning.');
    }
  }
  const ep = typeof parsed.baseUrl === 'string' ? validateEndpoint(parsed.baseUrl) : { ok: false as const, reason: 'baseUrl is required.' };
  if (!ep.ok) return fail(res, 400, 'invalid_endpoint', ep.reason);
  const access = await remoteEndpointAccess(req, ep.url, opts);
  if (access.blocked) {
    return fail(res, 403, 'forbidden', PRIVATE_ENDPOINT);
  }
  const typed = typeof parsed.apiKey === 'string' ? parsed.apiKey : '';
  if (typed && !/^[\x21-\x7e]{1,4096}$/.test(typed)) return fail(res, 400, 'bad_request', 'The API key contains invalid characters.');
  const useLocal = !typed && !!opts.serverApiKey && localKeyApplies(ep.url, opts.serverKeyHosts, !opts.serverKeyHosts);
  const openRouter = isOpenRouter(ep.url, opts.openRouterKeyHosts, !opts.openRouterKeyHosts);
  const useOpenRouter = !typed && !useLocal && !!opts.openRouterApiKey && openRouter;
  const openCode = isOpenCode(ep.url, opts.openCodeHosts, !opts.openCodeHosts);
  let onOpenCode: OpenCodeKey | null = null;
  try {
    if (openCode) onOpenCode = await openCodeKey(opts, typed);
  } catch (e) {
    return fail(res, 502, 'upstream_unreachable', (e as Error).message);
  }
  const useCustom = !typed && !useLocal && !useOpenRouter && !onOpenCode?.key && customKeyApplies(ep.url, opts);
  let key = useLocal ? opts.serverApiKey! : useOpenRouter ? opts.openRouterApiKey! : onOpenCode?.key ? onOpenCode.key : useCustom ? opts.customApiKey! : typed;
  if (isPassphrase(opts, key)) return fail(res, 400, 'invalid_key', PASSPHRASE_AS_KEY);
  // OpenRouter rejects a request without a key; say so before anything is sent. Management and NanoGPT keys never stand in.
  if (openRouter && !key) return fail(res, 400, 'no_key', 'No OpenRouter API key is available. Enter or save your regular OpenRouter API key in Connection; a management key cannot send requests.');
  if (openCode && !key) return fail(res, 400, 'no_key', opts.openCodeAccount?.wasEnded ? OPENCODE_ENDED : OPENCODE_NO_KEY);
  const costField = openCode ? 'x_opencode' : 'x_openrouter';
  const bad = validateBody(parsed.body, localKeyApplies(ep.url, opts.serverKeyHosts, !opts.serverKeyHosts), openRouter);
  if (bad) return fail(res, 400, 'bad_request', `Invalid request: ${bad}.`);
  let tag: LabTag | null = null;
  if (parsed.lab !== undefined) {
    tag = parseLabTag(parsed.lab);
    if (!tag || !opts.dataDir || !(await labStoryExists(opts.dataDir, tag.storyId))) return fail(res, 400, 'bad_request', 'The lab tag does not name an existing lab story.');
  }
  const cap = tag ? startCapture(res) : null;

  const url = `${ep.url}/chat/completions`;
  const facts = openCode && isObj(parsed.body) ? await opts.openCodeModels?.facts(openCodeRoot(ep.url), String(parsed.body.model)) : undefined;
  const native = openCode && isObj(parsed.body) ? openCodeRequest(parsed.body, facts, clientName(opts.version)) : null;
  // Both report usage.cost in USD (https://openrouter.ai/docs/guides/administration/usage-accounting,
  // https://opencode.ai/docs/console/api/inference#cost). OpenCode reports 0 for what a Go subscription covers, so the model's
  // monthly limit travels along to tell how much of the subscription the reply used.
  const costMarker = openRouter || openCode ? { currency: 'USD', costSource: 'usage.cost', ...(facts?.monthly && isOpenCodeGo(ep.url) ? { monthly: facts.monthly } : {}) } : null;
  const sent = native ? native.body : parsed.body;
  let bodyText = JSON.stringify(sent);
  const wantsStream = isObj(parsed.body) && parsed.body.stream === true;
  const tools = isObj(parsed.body) && hasTools(parsed.body);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let capTimer: ReturnType<typeof setTimeout> | undefined;
  let timedOut: { why: string; ms: number } | null = null;
  const arm = (ms: number | undefined, why: string) => {
    clearTimeout(timer);
    timer = ms ? setTimeout(() => { timedOut = { why, ms }; ac.abort('timeout'); }, ms) : undefined;
  };
  const watch = (body: ReadableStream<Uint8Array>) => opts.generationIdleTimeoutMs
    ? body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, ctl) { arm(opts.generationIdleTimeoutMs, 'idle'); ctl.enqueue(chunk); } }))
    : body;
  arm(opts.generationHeadersTimeoutMs, 'headers');
  if (opts.generationMaxMs) capTimer = setTimeout(() => { timedOut = { why: 'max', ms: opts.generationMaxMs! }; ac.abort('timeout'); }, opts.generationMaxMs);
  const timeoutText = () => {
    const t = timedOut as { why: string; ms: number } | null;
    const s = t ? (t.ms < 1000 ? `${t.ms} ms` : `${Math.round(t.ms / 1000)} s`) : '';
    return !t ? 'The provider timed out.' : t.why === 'headers' ? `The provider sent no response within the configured ${s} limit.`
      : t.why === 'idle' ? `The provider went silent for the configured ${s} limit.` : `The configured ${s} limit for one generation was reached.`;
  };
  const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json', ...native?.headers, ...onOpenCode?.headers };
  if (wantsStream) headers.accept = 'text/event-stream, application/json';
  if (key) headers.authorization = `Bearer ${key}`;
  let streaming = false;
  let requestId: string | null = null;
  let accounting: GenerationAccounting | undefined;
  const writeFrame = async (frame: GenerateFrame) => {
    if (res.destroyed || res.writableEnded) throw new Error('The client disconnected.');
    if (!res.write(JSON.stringify(frame) + '\n')) await once(res, 'drain', { signal: ac.signal });
  };
  try {
    const post = () => (opts.generationTransport ?? upstreamPost)(url, headers, bodyText, ac.signal, access.lookup);
    let up = await post();
    // Nothing was generated, so asking again with a renewed sign-in is safe.
    const again = up.status === 401 ? await openCodeAgain(opts, onOpenCode) : null;
    if (again) {
      await up.body?.cancel();
      // A saved key that takes over may belong to another workspace.
      for (const name of Object.keys(onOpenCode!.headers)) delete headers[name];
      onOpenCode = again;
      key = again.key;
      Object.assign(headers, again.headers, { authorization: `Bearer ${key}` });
      up = await post();
    }
    let refusal: string | null = null;
    // Without a limit some gateways ask for the model's maximum. A fixed provider or a key with a budget may refuse that before
    // generating anything, so nothing is billed and a smaller request can follow.
    let asked: number | undefined;
    for (let tries = 0; tries < 2 && [400, 402, 429].includes(up.status) && isObj(parsed.body); tries++) {
      refusal = await readUpstream(up, body => body);
      const limit = parsed.body.max_tokens === undefined && refusal ? outputLimitOf(refusal) ?? affordableOutput(refusal, asked) : null;
      if (!limit || limit === asked) break;
      asked = limit;
      bodyText = JSON.stringify({ ...(sent as Record<string, unknown>), max_tokens: limit });
      up = await post();
      refusal = null;
    }
    arm(opts.generationIdleTimeoutMs, 'idle');
    requestId = up.headers.get('x-request-id');
    if (cap) { cap.ttfb = Date.now() - cap.started; cap.status = up.status; cap.contentType = up.headers.get('content-type'); }
    if (up.status >= 300 && up.status < 400) {
      await up.body?.cancel();
      return fail(res, 502, 'redirect_blocked', 'The provider tried to redirect the request. Redirects are blocked so credentials are never forwarded.', { upstreamStatus: up.status });
    }
    if (up.ok) shareLocalModel(req, ep.url, opts);
    if (up.ok && wantsStream && up.headers.get('content-type')?.includes('text/event-stream') && up.body) {
      res.writeHead(200, {
        'content-type': 'application/x-ndjson; charset=utf-8',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'x-accel-buffering': 'no',
      });
      streaming = true;
      await writeFrame({ type: 'start', requestId });
      // Long reasoning is not a stall and has no time limit; only the opt-in watchdog (idle/max) ends a stream.
      const watched = watch(up.body);
      const completion = await consumeCompletionStream(
        watched,
        async (delta) => {
          if (cap) { if (delta.reasoning) noteDelta(cap, 'reasoning', delta.reasoning.length); if (delta.content) noteDelta(cap, 'content', delta.content.length); }
          await writeFrame({ type: 'delta', delta });
        },
        cap ? (data, ms) => {
          if (cap.linesBytes < MAX_LAB_CAPTURE_RAW_BYTES) {
            const b = Buffer.byteLength(data, 'utf8') + 16;
            if (cap.linesBytes + b <= MAX_LAB_CAPTURE_RAW_BYTES) {
              cap.lines.push([ms, data]);
              cap.linesBytes += b;
            }
          }
        } : undefined,
        tools ? { tools, onAccounting: async (value) => {
          if (costMarker) value.providerExtras[costField] = costMarker;
          accounting = value;
          await writeFrame({ type: 'accounting', accounting });
        } } : undefined,
      );
      if (!completion.content.trim() && !completion.toolCalls?.length) {
        if (completion.usage != null || completion.providerExtras.x_nanogpt_pricing != null) {
          accounting = { usage: completion.usage, providerExtras: { ...completion.providerExtras, ...(costMarker ? { [costField]: costMarker } : {}) } };
        }
        throw emptyCompletionError(completion.finishReason);
      }
      if (costMarker) completion.providerExtras[costField] = costMarker;
      await writeFrame({ type: 'result', response: { ok: true, ...completion, requestId, request: { url, body: bodyText } } });
      res.end();
      return;
    }
    const buf = refusal ?? await readUpstream(up, watch);
    if (buf === null) return fail(res, 502, 'bad_upstream_response', 'The provider response was too large.');
    if (cap) cap.rawBody = buf;
    if (!up.ok) {
      const code = isObj(parsed.body) && parsed.body.provider !== undefined ? upstreamErrorCode(buf) : null;
      const limit = outputLimitOf(buf);
      const tooLong = up.status === 402 || up.status === 429 ? null : tooLongMessage(buf, isObj(parsed.body) && parsed.body.max_tokens !== undefined);
      const friendly = tooLong ?? (code ? providerErrorMessage(code) : limit
        ? `This provider accepts at most ${limit.toLocaleString('en-US')} output tokens. Lower Output token limit in Chat settings.` : (!openCode ? null : up.status === 401 && onOpenCode?.account ? OPENCODE_ENDED : explainRefusal(up.status, buf, up.headers.get('retry-after'), [key, ...savedSecrets(opts)])) ?? spendingLimitMessage(buf));
      return fail(res, 502, tooLong ? 'context_length' : 'upstream_error', friendly ?? `The provider returned HTTP ${up.status}.`, { upstreamStatus: up.status, ...(friendly ? {} : { detail: scrub(buf, key) }) });
    }
    let j: Record<string, unknown>;
    try {
      j = JSON.parse(buf) as Record<string, unknown>;
    } catch {
      return fail(res, 502, 'bad_upstream_response', 'The provider did not return JSON.', { detail: scrub(buf, key) });
    }
    const choice = (Array.isArray(j.choices) ? tools ? j.choices.find((v) => isObj(v) && (v.index === 0 || v.index === undefined)) : j.choices[0] : null) as Record<string, unknown> | null;
    const msg = (choice?.message ?? null) as Record<string, unknown> | null;
    const content = typeof msg?.content === 'string' ? msg.content : '';
    const rawReasoning = isObj(msg) ? readableReasoning(msg) : '';
    const extras: Record<string, unknown> = {};
    if (j.x_nanogpt_pricing !== undefined) extras.x_nanogpt_pricing = j.x_nanogpt_pricing;
    if (costMarker) extras[costField] = costMarker;
    if (j.usage != null || j.x_nanogpt_pricing != null) accounting = { usage: j.usage ?? null, providerExtras: extras };
    if (j.error || choice?.finish_reason === 'error') return fail(res, 502, 'upstream_error', 'The provider reported an error during generation.', {}, accounting);
    const toolCalls = tools ? bufferedToolCalls(msg?.tool_calls) : [];
    const rawDetails = tools && Array.isArray(msg?.reasoning_details) && msg.reasoning_details.length ? msg.reasoning_details : undefined;
    const detailBytes = rawDetails ? Buffer.byteLength(JSON.stringify(rawDetails)) : 0;
    const details = detailBytes <= MAX_PASSBACK_REASONING ? rawDetails : undefined;
    const plainFull = !details && toolCalls.length && isObj(msg) ? plainReasoning(msg) : undefined;
    if (toolCalls.length && (detailBytes || Buffer.byteLength(plainFull ?? '')) > MAX_PASSBACK_REASONING) {
      throw new CompletionProtocolError('The data required to resume this function call exceeds the replay limit. Nothing was committed.');
    }
    const boundedReasoning = rawReasoning.length > MAX_DISPLAY_REASONING_CHARS
      ? rawReasoning.slice(0, MAX_DISPLAY_REASONING_CHARS).replace(/[\ud800-\udbff]$/, '') + boundedReasoningNote() : rawReasoning;
    const replayLarger = plainFull !== undefined && plainFull.length > MAX_DISPLAY_REASONING_CHARS;
    const reasoning = boundedReasoning.trim() ? boundedReasoning : plainFull ?? null;
    if (tools && msg?.reasoning_details != null && !Array.isArray(msg.reasoning_details)) throw new CompletionProtocolError('The provider sent invalid reasoning_details.');
    if (!content.trim() && !toolCalls.length) {
      const empty = emptyCompletionError(choice?.finish_reason);
      const reported = accounting ?? (j.usage != null || j.x_nanogpt_pricing != null ? { usage: j.usage ?? null, providerExtras: extras } : undefined);
      return fail(res, 502, empty.code, empty.message, {}, reported);
    }
    const runaway = checkComplete(content, rawReasoning || plainFull || null);
    if (runaway) return fail(res, 502, 'degenerate_output', DEGENERATE_MESSAGE, { detail: runaway }, accounting);
    send(res, 200, {
      ok: true,
      content,
      reasoning,
      ...(plainFull !== undefined && !msg?.reasoning && typeof msg?.reasoning_content === 'string' ? { reasoningField: 'reasoning_content' } : {}),
      ...(replayLarger ? { replayReasoning: plainFull } : {}),
      ...(toolCalls.length ? { toolCalls } : {}),
      ...(details ? { reasoningDetails: details } : {}),
      usage: j.usage ?? null,
      providerExtras: extras,
      requestId,
      model: typeof j.model === 'string' ? j.model : null,
      finishReason: typeof choice?.finish_reason === 'string' ? choice.finish_reason : null,
      request: { url, body: bodyText },
    });
  } catch (e) {
    if (e instanceof DegenerateOutputError) {
      ac.abort('degenerate');
      if (streaming && !res.destroyed) {
        const response: GenerateErr = { ok: false, error: { code: 'degenerate_output', message: DEGENERATE_MESSAGE, detail: e.reason, ...(requestId ? { requestId } : {}) }, ...(accounting ? { accounting } : {}) };
        res.end(JSON.stringify({ type: 'result', response }) + '\n');
        return;
      }
      return fail(res, 502, 'degenerate_output', DEGENERATE_MESSAGE, { detail: e.reason }, accounting);
    }
    if (ac.signal.aborted && ac.signal.reason !== 'timeout') return;
    const timeout = ac.signal.reason === 'timeout';
    if (streaming && !res.destroyed) {
      const reportFinish = e instanceof CompletionStreamError && (tools || ['length', 'content_filter', 'empty_response'].includes(e.code));
      const code = reportFinish ? e.code : tools && e instanceof CompletionProtocolError ? 'protocol_error' : 'stream_failed';
      const response: GenerateErr = {
        ok: false,
        error: {
          code: timeout ? 'upstream_timeout' : code,
          message: timeout ? `${timeoutText()} The incomplete reply was not saved.` : reportFinish || (tools && e instanceof CompletionProtocolError)
            ? e.message : 'The response stream failed. The incomplete reply was not saved.',
          detail: e instanceof Error ? scrub(e.message, key) : undefined,
          ...(requestId ? { requestId } : {}),
        },
        ...(accounting ? { accounting } : {}),
      };
      res.end(JSON.stringify({ type: 'result', response }) + '\n');
      return;
    }
    if (tools && e instanceof CompletionProtocolError) return fail(res, 502, 'protocol_error', e.message, requestId ? { requestId } : {}, accounting);
    if (timeout) return fail(res, 504, 'upstream_timeout', timeoutText(), {}, accounting);
    const m = e instanceof Error ? e.message : 'network error';
    const cut = /ECONNRESET|socket hang up|other side closed|terminated|EPIPE/i.test(m);
    fail(res, 502, 'upstream_unreachable', cut
      ? 'The provider cut the connection before replying. Nothing was saved, but the request may have been billed. Try again.'
      : 'Could not reach the provider.', { detail: scrub(m, key) }, accounting);
  } finally {
    clearTimeout(timer);
    clearTimeout(capTimer);
    if (cap && tag && opts.dataDir) await finishCapture(opts.dataDir, tag, cap, { url, body: bodyText }, requestId, [key, ...savedSecrets(opts)].filter((s): s is string => !!s));
  }
}

async function readUpstream(up: Response, watch: (body: ReadableStream<Uint8Array>) => ReadableStream<Uint8Array>): Promise<string | null> {
  if (!up.body) return '';
  const reader = watch(up.body).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_UPSTREAM) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString('utf8');
}

const PACKABLE = new Set(['.html', '.js', '.css', '.svg', '.json', '.webmanifest', '.txt', '.md']);
const packed = new Map<string, { tag: string; bytes: Promise<Buffer> }>();

/** One of the app's own files, compressed the first time somebody asks for it and again only when it changes. */
function pack(file: string, tag: string): Promise<Buffer> {
  const known = packed.get(file);
  if (known?.tag === tag) return known.bytes;
  const bytes = readFile(file).then((b) => promisify(gzip)(b, { level: 9 }));
  packed.set(file, { tag, bytes });
  bytes.catch(() => packed.delete(file));
  return bytes;
}

function acceptsGzip(req: IncomingMessage): boolean {
  const m = /(?:^|,)\s*gzip\s*(?:;\s*q=([\d.]+)\s*)?(?=,|$)/i.exec(String(req.headers['accept-encoding'] ?? ''));
  return !!m && (m[1] === undefined || Number(m[1]) > 0);
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, distDir: string): Promise<void> {
  let urlPath: string;
  try {
    urlPath = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain' }).end('Bad request');
    return;
  }
  const root = resolve(distDir);
  let file = resolve(join(root, normalize(urlPath)));
  if (file !== root && !file.startsWith(root + sep)) {
    res.writeHead(403).end();
    return;
  }
  let st = statSync(file, { throwIfNoEntry: false });
  if ((!st || st.isDirectory()) && !extname(urlPath)) {
    file = join(root, 'index.html');
    st = statSync(file, { throwIfNoEntry: false });
  }
  if (!st?.isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  const type = MIME[extname(file)] ?? 'application/octet-stream';
  const packable = st.size >= 1024 && PACKABLE.has(extname(file));
  // Weak, because it stands for the same file whether it is sent compressed or not.
  const tag = `W/"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
  const headers = {
    'cache-control': file.includes(`${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
    etag: tag,
    ...(packable ? { vary: 'accept-encoding' } : {}),
    'content-security-policy': CSP,
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
  };
  if (String(req.headers['if-none-match'] ?? '').split(',').some((x) => x.trim().replace(/^W\//, '') === tag.slice(2))) {
    res.writeHead(304, headers).end();
    return;
  }
  if (packable && acceptsGzip(req)) {
    const bytes = await pack(file, tag);
    res.writeHead(200, { ...headers, 'content-type': type, 'content-encoding': 'gzip', 'content-length': bytes.length });
    res.end(req.method === 'HEAD' ? undefined : bytes);
    return;
  }
  res.writeHead(200, { ...headers, 'content-type': type });
  if (req.method === 'HEAD') return void res.end();
  const stream = createReadStream(file);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    else res.destroy();
  });
  res.on('close', () => { if (!res.writableEnded) stream.destroy(); });
  stream.pipe(res);
}

function clientIp(req: IncomingMessage): string {
  return (req.socket.remoteAddress ?? 'unknown').replace(/^::ffff:/, '');
}

async function login(req: IncomingMessage, res: ServerResponse, opts: AppOptions, sessions: SessionStore, limiter: RateLimiter): Promise<void> {
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  if (!opts.passphrase) return send(res, 200, { ok: true, auth: 'none' });
  const ip = clientIp(req);
  if (limiter.blocked(ip)) return fail(res, 429, 'rate_limited', 'Too many failed attempts. Wait a minute and try again.');
  const text = await readBody(req, 8 * 1024);
  if (text === null) return fail(res, 413, 'payload_too_large', 'Request body is too large.');
  let given = '';
  try {
    const p: unknown = JSON.parse(text);
    if (isObj(p) && typeof p.passphrase === 'string') given = p.passphrase;
  } catch {
    given = '';
  }
  if (!given || !checkPassphrase(given, opts.passphrase)) {
    limiter.fail(ip);
    return fail(res, 401, 'unauthorized', 'Wrong passphrase.');
  }
  limiter.reset(ip);
  const token = await sessions.create();
  send(res, 200, { ok: true, auth: 'required' }, { 'set-cookie': sessionCookie(req, token) });
}

function parseBase(req: IncomingMessage): number | undefined {
  const q = (req.url ?? '').split('?')[1];
  if (!q) return undefined;
  const v = new URLSearchParams(q).get('base');
  if (v === null || !/^\d{1,16}$/.test(v)) return undefined;
  return Number(v);
}

async function library(req: IncomingMessage, res: ServerResponse, path: string, opts: AppOptions, store: LibraryStore): Promise<void> {
  if (path === '/api/library') {
    if (req.method !== 'GET') return fail(res, 405, 'bad_request', 'Use GET.');
    if (!readAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    return send(res, 200, { ok: true, ...(await store.list()) });
  }
  if (path.startsWith('/api/library/conflicts/')) return conflictRoute(req, res, path, opts, store);
  const parts = path.slice('/api/library/'.length).split('/');
  if (parts.length === 3 && parts[1] === 'media') {
    let sid: string;
    let last: string;
    try {
      sid = decodeURIComponent(parts[0] ?? '');
      last = decodeURIComponent(parts[2] ?? '');
    } catch {
      return fail(res, 400, 'invalid_id', 'Invalid story id.');
    }
    if (!/^[\w-]{1,64}$/.test(sid) || !(last === 'missing' || /^[0-9a-f]{32}$/.test(last))) return fail(res, 400, 'invalid_id', 'Invalid story or media id.');
    return mediaRoute(req, res, sid, last, opts, store);
  }
  let id: string;
  try {
    id = decodeURIComponent(path.slice('/api/library/'.length));
  } catch {
    return fail(res, 400, 'invalid_id', 'Invalid story id.');
  }
  if (!/^[\w-]{1,64}$/.test(id)) return fail(res, 400, 'invalid_id', 'Invalid story id.');
  if (req.method === 'GET') {
    if (!readAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    const text = await store.get(id);
    if (text === null) return fail(res, 404, 'not_found', 'No such story.');
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return void res.end(text);
  }
  if (req.method !== 'PUT' && req.method !== 'DELETE') return fail(res, 405, 'bad_request', 'Method not allowed.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  if (req.method === 'DELETE') {
    const r = await store.delete(id, parseBase(req));
    if (r.ok && opts.dataDir) await deleteStoryLog(opts.dataDir, id);
    return r.ok ? send(res, 200, { ok: true }) : fail(res, r.status, r.code, r.message);
  }
  const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  const text = await readBody(req, store.maxBytes);
  if (text === null) return fail(res, 413, 'payload_too_large', 'The story is larger than the server limit.');
  const r = await store.put(id, text, parseBase(req), { migrate: parseMigrate(req) });
  if (!r.ok) return fail(res, r.status, r.code, r.message, r.missing ? { missing: r.missing } : {});
  send(res, 200, r);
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

/** /api/library/:id/media/:mediaId (GET, PUT) and /api/library/:id/media/missing (POST). Blobs are opaque ciphertext. */
async function mediaRoute(req: IncomingMessage, res: ServerResponse, id: string, last: string, opts: AppOptions, store: LibraryStore): Promise<void> {
  if (last === 'missing') {
    if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use POST.');
    if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
    if (ct !== 'application/json') return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
    const text = await readBody(req, 256 * 1024);
    if (text === null) return fail(res, 413, 'payload_too_large', 'The request is too large.');
    let ids: unknown = null;
    try {
      const p: unknown = JSON.parse(text);
      ids = isObj(p) ? p.ids : null;
    } catch {
      ids = null;
    }
    const r = await store.missingMedia(id, ids);
    return r.ok ? send(res, 200, { ok: true, missing: r.missing }) : fail(res, r.status, r.code, r.message);
  }
  if (req.method === 'GET') {
    if (!readAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    const r = await store.getMedia(id, last);
    if (!r.ok) return fail(res, r.status, r.code, r.message);
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': r.bytes.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    return void res.end(r.bytes);
  }
  if (req.method !== 'PUT') return fail(res, 405, 'bad_request', 'Method not allowed.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/octet-stream') return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/octet-stream.');
  const bytes = await readBuffer(req, MAX_MEDIA_BLOB_BYTES);
  if (bytes === null) return fail(res, 413, 'payload_too_large', 'The image is larger than the server limit.');
  const r = await store.putMedia(id, last, bytes);
  return r.ok ? send(res, 200, { ok: true, created: r.created }) : fail(res, r.status, r.code, r.message);
}

function parseMigrate(req: IncomingMessage): boolean {
  const q = (req.url ?? '').split('?')[1];
  return !!q && new URLSearchParams(q).get('migrate') === '1';
}

function parseIfMatch(req: IncomingMessage): string | undefined {
  const v = req.headers['if-match'];
  if (typeof v !== 'string') return undefined;
  const m = /^"([0-9a-f]{64})"$/.exec(v.trim());
  return m?.[1] ?? '';
}

async function conflictRoute(req: IncomingMessage, res: ServerResponse, path: string, opts: AppOptions, store: LibraryStore): Promise<void> {
  let name: string;
  try {
    name = decodeURIComponent(path.slice('/api/library/conflicts/'.length));
  } catch {
    return fail(res, 400, 'invalid_id', 'Invalid conflict file name.');
  }
  if (!/^[\w-]{1,64}\.conflict-\d+(?:-\d+)?\.json$/.test(name)) return fail(res, 400, 'invalid_id', 'Invalid conflict file name.');
  if (req.method === 'GET') {
    if (!readAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
    const r = await store.getConflict(name);
    if (!r.ok) return fail(res, r.status, r.code, r.message);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', etag: `"${r.revision}"` });
    return void res.end(r.text);
  }
  if (req.method !== 'PUT' && req.method !== 'DELETE') return fail(res, 405, 'bad_request', 'Method not allowed.');
  if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const match = parseIfMatch(req);
  if (match === undefined) return fail(res, 428, 'precondition_required', 'If-Match is required.');
  if (req.method === 'DELETE') {
    const r = await store.deleteConflict(name, match);
    return r.ok ? send(res, 200, { ok: true }) : fail(res, r.status, r.code, r.message);
  }
  const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  const text = await readBody(req, store.maxBytes);
  if (text === null) return fail(res, 413, 'payload_too_large', 'The story is larger than the server limit.');
  const r = await store.encryptConflict(name, text, match);
  if (!r.ok) return fail(res, r.status, r.code, r.message, r.missing ? { missing: r.missing } : {});
  send(res, 200, { ok: true, revision: r.revision }, { etag: `"${r.revision}"` });
}

export function createApp(opts: AppOptions = {}): Server {
  const distDir = opts.distDir ?? 'dist';
  const sessions = new SessionStore(opts.passphrase && opts.dataDir ? { file: join(opts.dataDir, '.sessions.json'), passphrase: opts.passphrase } : null);
  const limiter = opts.loginLimiter ?? new RateLimiter();
  const store = opts.dataDir
    ? new LibraryStore(opts.dataDir, opts.maxStoryBytes ?? DEFAULT_MAX_STORY_BYTES, [opts.serverApiKey, opts.openRouterApiKey, opts.openCodeApiKey, opts.openRouterManagementKey, opts.customApiKey, ...(opts.openCodeAccount?.secrets() ?? [])], { maxMediaBytes: opts.maxMediaBytes, mediaGraceMs: opts.mediaGraceMs })
    : null;
  if (opts.openCodeAccount) opts.openCodeAccount.onToken = (token) => store?.addSecret(token);
  opts.openCodeModels ??= new OpenCodeModels(() => clientName(opts.version));
  const auth = opts.passphrase ? 'required' : 'none';
  const credits = createCreditsClient(() => opts.openRouterCreditsOrigin ?? OPENROUTER_CREDITS_ORIGIN, opts.upstreamTimeoutMs ?? 15_000);
  const mcp = new McpManager(opts.dataDir);
  const replies = new Replies(opts.replyLimits);
  const isLocalAllowed = (req: IncomingMessage) => !!opts.passphrase || opts.noAuth === true || isDirectLocal(req);
  // Running local commands needs a request made on this computer, not one forwarded by tailscale serve or another proxy.
  const isStdioAllowed = (req: IncomingMessage) => isDirectLocal(req) || (opts.allowRemoteMcpStdio === true && !!opts.passphrase);
  // Starting or calling one that is set up already also works for whoever signed in. Without a passphrase that is everybody on the network.
  const isStdioUseAllowed = (req: IncomingMessage) => isDirectLocal(req) || !!opts.passphrase || opts.allowRemoteMcpStdio === true;
  const server = createHttp((req, res) => {
    void (async () => {
      try {
        if (!hostAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Unexpected Host header.');
        const path = (req.url ?? '/').split('?')[0] ?? '/';
        if (path === '/api/health' && req.method === 'GET') {
          const authed = !opts.passphrase || sessions.verify(readCookie(req, SESSION_COOKIE));
          if (opts.passphrase && !authed) return send(res, 200, { ok: true, auth, session: false });
          return send(res, 200, { ok: true, version: opts.version ?? null, updates: !!opts.updater, serverKey: !!opts.serverApiKey, openRouterKey: !!opts.openRouterApiKey, openCodeKey: !!opts.openCodeApiKey, openCodeAccount: !!opts.openCodeAccount?.connected, customKeyUrl: opts.customApiKey && opts.customBaseUrl ? opts.customBaseUrl : null, openRouterManagementKey: !!opts.openRouterManagementKey, remote: !!opts.remote, auth, ...(opts.passphrase ? { session: authed } : {}) });
        }
        if (path === '/api/login') {
          if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use POST.');
          return await login(req, res, opts, sessions, limiter);
        }
        if (path === '/api/logout') {
          if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use POST.');
          if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
          await sessions.delete(readCookie(req, SESSION_COOKIE));
          return send(res, 200, { ok: true }, opts.passphrase ? { 'set-cookie': clearedCookie(req) } : {});
        }
        if (path.startsWith('/api/') && opts.passphrase && !sessions.verify(readCookie(req, SESSION_COOKIE))) {
          return fail(res, 401, 'unauthorized', 'Sign in first.');
        }
        if (path === '/api/generate') {
          if (req.method !== 'POST') return fail(res, 405, 'bad_request', 'Use POST.', {});
          const id = req.headers[REPLY_ID_HEADER];
          if (id === undefined) return await generate(req, res, opts);
          const reply = replies.start(String(id), req, res);
          if (!reply) return fail(res, 400, 'bad_request', 'Invalid reply id.');
          try {
            // It has everything that generate() uses of a response.
            await generate(req, reply as unknown as ServerResponse, opts);
          } finally {
            if (!reply.writableEnded) reply.destroy();
          }
          return;
        }
        if (path.startsWith('/api/generate/')) {
          // The rest of a reply whose connection was lost, or the end of one that nobody wants any more. Same checks as for generating.
          if (req.method !== 'POST' && req.method !== 'DELETE') return fail(res, 405, 'bad_request', 'Use POST or DELETE.');
          if (!originAllowed(req, opts)) return fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
          const reply = replies.get(path.slice('/api/generate/'.length));
          if (req.method === 'DELETE') {
            reply?.destroy();
            return send(res, 200, { ok: true });
          }
          const at = new URL(req.url ?? '/', 'http://x').searchParams.get('from') ?? '';
          if (!/^\d{1,15}$/.test(at) || !reply?.attach(res, Number(at))) return fail(res, 404, 'not_found', 'This reply is not here any more.');
          return;
        }
        if (path === '/api/generate-image') {
          return await imageGenRoute(req, res, {
            send,
            fail,
            originAllowed: (r) => originAllowed(r, opts),
            readBody,
            isPassphrase: (k) => isPassphrase(opts, k),
            remoteBlocked: (r, url) => remoteEndpointBlocked(r, url, opts),
            secrets: () => savedSecrets(opts),
            credential: async (url, typed) => {
              const openCode = isOpenCode(url, opts.openCodeHosts, !opts.openCodeHosts) ? await openCodeKey(opts, typed).catch(() => null) : null;
              if (openCode?.key) return { key: openCode.key, headers: { ...openCode.headers, 'user-agent': clientName(opts.version) } };
              if (typed) return { key: typed };
              if (opts.serverApiKey && localKeyApplies(url, opts.serverKeyHosts, !opts.serverKeyHosts)) return { key: opts.serverApiKey };
              if (opts.openRouterApiKey && isOpenRouter(url, opts.openRouterKeyHosts, !opts.openRouterKeyHosts)) return { key: opts.openRouterApiKey };
              return { key: customKeyApplies(url, opts) ? opts.customApiKey! : '' };
            },
          });
        }
        if (path === '/api/models') return await modelsRoute(req, res, opts);
        if (path === '/api/model-providers') return await providersRoute(req, res, opts);
        if (path === '/api/balance') return await balanceRoute(req, res, opts);
        if (path === '/api/opencode-usage') return await openCodeUsageRoute(req, res, opts);
        if (path === '/api/opencode-account') return await openCodeAccountRoute(req, res, opts);
        if (path === '/api/openrouter-balance') return await creditsRoute(req, res, opts, credits);
        if (path === '/api/server-key') return await serverKeyRoute(req, res, opts, store, credits);
        if (path === '/api/update') return await updateRoute(req, res, opts);
        if (path === '/api/remote') return await remoteRoute(req, res, opts, sessions);
        if (path.startsWith('/api/web/')) {
          return await webBrowserRoute(req, res, path, {
            send,
            fail,
            readAllowed: (r) => readAllowed(r, opts),
            originAllowed: (r) => originAllowed(r, opts),
            readBody,
            isLocalAllowed,
            allowLoopback: opts.allowWebLoopback,
          });
        }
        if (path === '/api/mcp/servers' || path.startsWith('/api/mcp/')) {
          return await mcpRoute(req, res, path, mcp, {
            send,
            fail,
            readAllowed: (r) => readAllowed(r, opts),
            originAllowed: (r) => originAllowed(r, opts),
            readBody,
            isLocalAllowed,
            isStdioAllowed,
            isStdioUseAllowed,
          });
        }
        if ((path === '/api/extra-prompt' || path === '/api/saved-protagonist' || path === '/api/master-vault') && opts.dataDir) {
          const dataDir = opts.dataDir;
          const presetId = path === '/api/extra-prompt' ? 'extra-prompt' : path === '/api/saved-protagonist' ? 'saved-protagonist' : 'master-vault';
          return await protectedPresetRoute(req, res, { dataDir, send, fail, readBody, readAllowed: (r) => readAllowed(r, opts), originAllowed: (r) => originAllowed(r, opts) }, presetId);
        }
        if (opts.dataDir && (path === '/api/character-library' || path.startsWith('/api/character-library/'))) {
          return await characterLibraryRoute(req, res, path, { dataDir: opts.dataDir, send, fail, readBody, readAllowed: (r) => readAllowed(r, opts), originAllowed: (r) => originAllowed(r, opts) });
        }
        if (opts.dataDir && (path === '/api/plain-characters' || path.startsWith('/api/plain-characters/'))) {
          return await plainCharacterLibraryRoute(req, res, path, { dataDir: opts.dataDir, send, fail, readBody, readAllowed: (r) => readAllowed(r, opts), originAllowed: (r) => originAllowed(r, opts) });
        }
        if (opts.requireCurrentClient && req.method === 'GET' && /^\/api\/(plain-stories|library)\/[\w-]+$/.test(path) && !(Number(req.headers['x-sillynexus-client']) >= 2)) {
          return fail(res, 426, 'client_outdated', 'SillyNexus was updated. Reload this page to open your stories.');
        }
        if (opts.dataDir && (path === '/api/plain-stories' || path.startsWith('/api/plain-stories/'))) {
          return await plainLibraryRoute(req, res, path, { dataDir: opts.dataDir, send, fail, readBody, readAllowed: (r) => readAllowed(r, opts), originAllowed: (r) => originAllowed(r, opts) });
        }
        if (opts.dataDir && (path === '/api/lab' || path.startsWith('/api/lab/'))) {
          return await labRoute(req, res, path, { dataDir: opts.dataDir, send, fail, readBody, readAllowed: (r) => readAllowed(r, opts), originAllowed: (r) => originAllowed(r, opts) });
        }
        if (opts.dataDir && path.startsWith('/api/telemetry/')) {
          return await telemetryRoute(req, res, path, {
            dataDir: opts.dataDir,
            secrets: savedSecrets(opts),
            send,
            fail,
            readBody,
            readAllowed: (r) => readAllowed(r, opts),
            originAllowed: (r) => originAllowed(r, opts),
          });
        }
        if (store && (path === '/api/library' || path.startsWith('/api/library/'))) return await library(req, res, path, opts, store);
        if (path.startsWith('/api/')) return fail(res, 404, 'bad_request', 'Unknown API route.');
        if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'bad_request', 'Method not allowed.');
        if (opts.devHandler) return opts.devHandler(req, res, () => res.writeHead(404).end());
        await serveStatic(req, res, distDir);
      } catch (e) {
        const problem = fileProblem(e);
        // A device that left in the middle of its request is no problem of this server.
        if (problem || !res.destroyed) {
          const detail = e instanceof Error ? (problem ? e.message : e.stack ?? e.message) : String(e);
          console.error(redactSecrets(`${new Date().toLocaleTimeString('en-US')} ${req.method} ${(req.url ?? '/').split('?')[0]} failed: ${detail}`, savedSecrets(opts)));
        }
        if (problem) return fail(res, problem.status, problem.code, problem.message);
        fail(res, 500, 'bad_request', 'Something went wrong in SillyNexus. Its window on the computer that runs it shows the details.');
      }
    })();
  });
  (server as unknown as { closeMcp?: () => Promise<void> }).closeMcp = () => mcp.close();
  server.on('close', () => {
    replies.close();
    void mcp.close();
  });
  return server;
}
