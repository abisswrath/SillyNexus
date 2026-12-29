import type { ChatBody, GenerateFrame, GenerateOk, GenerateResponse, GenerationAccounting, GenerationDelta } from './core/types.ts';
import type { CatalogResult } from './core/models.ts';
import type { ProviderResult } from './core/providers.ts';
import { isOpenRouter } from './core/endpoint.ts';
import type { Balance, OpenRouterCredits } from './core/balance.ts';
import type { GoLimits, GoPlan } from './core/openCode.ts';
import { isWireToolCall, streamLines } from './core/stream.ts';
import type { LabEvent, LabSummary, LabTag } from './core/labTypes.ts';

export type ClientResult = GenerateResponse | { aborted: true; accounting?: GenerationAccounting };

function validToolResult(result: GenerateOk): boolean {
  return (result.toolCalls === undefined || (Array.isArray(result.toolCalls) && result.toolCalls.every(isWireToolCall)))
    && (result.reasoningDetails == null || Array.isArray(result.reasoningDetails))
    && (result.replayReasoning === undefined || typeof result.replayReasoning === 'string')
    && (result.reasoningField === undefined || result.reasoningField === 'reasoning_content')
    && (result.reasoning == null || typeof result.reasoning === 'string');
}

/** Whether the local server holds a NanoGPT key (from .env.local). The key itself never reaches the browser. */
export async function fetchServerKey(): Promise<boolean> {
  try {
    const res = await fetch('/api/health', { credentials: 'same-origin', cache: 'no-store' });
    const json = (await res.json()) as { serverKey?: unknown };
    return json.serverKey === true;
  } catch {
    return false;
  }
}

const REPLY_ID_HEADER = 'x-sillynexus-reply';
/** The server sends a blank line after 15 seconds of silence. A connection without one for this long is gone, even if nobody said so. */
const SILENT_MS = 40_000;
/** The same, right after the phone woke up or got a network again. Asking again too soon costs nothing. */
const WAKE_MS = 1500;
/** The server answers at once when it is asked for the rest of a reply. */
const ANSWER_MS = 10_000;
/** How long a page on the screen tries to get back to the server before it says that the reply was cut. */
const RETRY_MS = 30_000;

const onScreen = () => typeof document === 'undefined' || document.visibilityState !== 'hidden';

/**
 * Sends a generation and hands over its answer. `body` outlives the connection: the server goes on receiving for some minutes, so
 * after a lost connection the rest is asked for, from the first byte that is missing here. The provider is never asked twice.
 * `end` has to be called when the answer is over; without the whole answer it also stops the provider.
 */
async function openReply(payload: string, signal: AbortSignal): Promise<{ res: Response; body: ReadableStream<Uint8Array> | null; end: (whole: boolean) => void }> {
  // Random, so that no other page can ask for this reply.
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  let link = new AbortController(), wake = () => {}, kept = false, received = 0;
  let silence: ReturnType<typeof setTimeout> | undefined;
  const expectWithin = (ms: number) => {
    clearTimeout(silence);
    silence = setTimeout(() => link.abort(), ms);
  };
  const post = (path: string, headers: Record<string, string>, body?: string) => {
    link = new AbortController();
    if (signal.aborted) link.abort();
    return fetch(path, { method: 'POST', headers, body, signal: link.signal, credentials: 'same-origin', referrerPolicy: 'no-referrer' });
  };
  const cancel = async () => {
    try {
      await fetch(`/api/generate/${id}`, { method: 'DELETE', keepalive: true, credentials: 'same-origin', referrerPolicy: 'no-referrer' });
    } catch { /* the server gives up by itself after some minutes */ }
  };
  const stop = () => {
    link.abort();
    wake();
  };
  const back = () => {
    if (!kept || !onScreen()) return;
    expectWithin(WAKE_MS);
    wake();
  };
  const events: [EventTarget, string, () => void][] = [[signal, 'abort', stop]];
  // The last one: the page is reloaded or closed, so nobody will come back for the reply.
  if (typeof document !== 'undefined') events.push([document, 'visibilitychange', back], [window, 'online', back], [window, 'pagehide', cancel]);
  for (const [target, name, f] of events) target.addEventListener(name, f);
  const end = (whole: boolean) => {
    clearTimeout(silence);
    for (const [target, name, f] of events) target.removeEventListener(name, f);
    if (!whole) void cancel();
  };

  /** Asks for the rest until the server answers. Null when it has none, or cannot be reached. */
  const goOn = async () => {
    for (let tried = 0, delay = 500; tried < RETRY_MS && !signal.aborted; delay = Math.min(delay * 2, 8000)) {
      const began = Date.now(), seen = onScreen();
      try {
        expectWithin(ANSWER_MS);
        const res = await post(`/api/generate/${id}?from=${received}`, {});
        if (res.status === 401) onUnauthorized?.();
        if (res.ok && res.body) return res.body.getReader();
        // Other than that, a proxy answers for a server that is not back yet.
        if (res.status < 500) return null;
      } catch { /* not back yet */ }
      // Coming back to the screen or to a network ends the wait.
      await new Promise<void>((resolve) => {
        wake = resolve;
        setTimeout(resolve, seen ? delay : 60_000);
      });
      // A sleeping phone also stops the clock of this page, and that time does not count.
      if (seen) tried += Math.min(Date.now() - began, ANSWER_MS + delay);
    }
    return null;
  };

  try {
    const res = await post('/api/generate', { 'content-type': 'application/json', [REPLY_ID_HEADER]: id }, payload);
    kept = res.headers.has(REPLY_ID_HEADER);
    if (!kept || !res.body) return { res, body: res.body, end };
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = res.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(out) {
        while (reader) {
          expectWithin(SILENT_MS);
          const { value } = await reader.read().catch(() => ({ value: undefined }));
          if (value) {
            received += value.byteLength;
            out.enqueue(value);
            return;
          }
          reader = signal.aborted ? null : await goOn();
        }
        out.error(new Error('The connection to the server was lost.'));
      },
      cancel: () => reader?.cancel(),
    }, { highWaterMark: 0 });
    return { res, body, end };
  } catch (e) {
    // The server may have received the request, although its answer never came.
    end(false);
    throw e;
  }
}

export async function requestGenerate(baseUrl: string, apiKey: string, body: ChatBody, signal: AbortSignal, onDelta?: (delta: GenerationDelta) => void, lab?: LabTag): Promise<ClientResult> {
  let streaming = false;
  let requestId: string | null = null;
  let accounting: GenerationAccounting | undefined;
  const tools = !!body.tools?.length;
  let whole = false, end = (_whole: boolean) => {};
  try {
    const reply = await openReply(JSON.stringify(lab ? { baseUrl, apiKey, body, lab } : { baseUrl, apiKey, body }), signal), { res } = reply;
    end = reply.end;
    if (res.status === 401) onUnauthorized?.();
    if (res.headers.get('content-type')?.includes('application/x-ndjson') && reply.body) {
      streaming = true;
      // Bound each frame in memory, not the lifetime number of bytes on an active connection.
      // The final frame also echoes the (JSON-escaped) request, including exact tool replay.
      for await (const line of streamLines(reply.body, Infinity, 96 * 1024 * 1024)) {
        if (!line.trim()) continue;
        const frame = JSON.parse(line) as GenerateFrame;
        if (!frame || typeof frame !== 'object') throw new Error('Invalid stream frame.');
        if (frame.type === 'start') {
          requestId = typeof frame.requestId === 'string' ? frame.requestId : null;
        } else if (frame.type === 'delta') {
          if (!frame.delta || (frame.delta.content !== undefined && typeof frame.delta.content !== 'string')
            || (frame.delta.reasoning !== undefined && typeof frame.delta.reasoning !== 'string')
            || (frame.delta.tool !== undefined && (!tools || typeof frame.delta.tool?.name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(frame.delta.tool.name)
              || !Number.isSafeInteger(frame.delta.tool.index) || frame.delta.tool.index < 0))) throw new Error('Invalid stream delta.');
          onDelta?.(frame.delta);
        } else if (frame.type === 'accounting' && tools) {
          const a = frame.accounting;
          if (!a || !('usage' in a) || !a.providerExtras || typeof a.providerExtras !== 'object' || Array.isArray(a.providerExtras)) {
            throw new Error('Invalid stream accounting.');
          }
          accounting = a;
        } else if (frame.type === 'result') {
          if (!frame.response || typeof frame.response.ok !== 'boolean') throw new Error('Invalid stream result.');
          whole = true;
          if (frame.response.ok && (typeof frame.response.content !== 'string' || (tools && !validToolResult(frame.response)))) throw new Error('Invalid stream result.');
          if (!frame.response.ok && !frame.response.accounting && accounting) return { ...frame.response, accounting };
          return frame.response;
        } else throw new Error('Unknown stream frame.');
      }
      throw new Error('The stream ended without a final result.');
    }
    const json = (await res.json()) as GenerateResponse;
    whole = true;
    if (typeof json !== 'object' || json === null || typeof json.ok !== 'boolean') throw new Error('shape');
    if (json.ok && typeof json.content !== 'string') throw new Error('shape');
    if (json.ok && tools && !validToolResult(json)) return { ok: false, error: { code: 'protocol_error', message: 'The server returned an invalid function response. Nothing was saved.' } };
    return json;
  } catch (e) {
    const billed = accounting ? { accounting } : {};
    if (signal.aborted || (e instanceof DOMException && e.name === 'AbortError')) return { aborted: true, ...billed };
    if (streaming) return { ok: false, error: {
      code: 'stream_interrupted',
      message: 'The response stream was interrupted or invalid. The incomplete reply was not saved; the provider may still bill it.',
      ...(requestId ? { requestId } : {}),
    }, ...billed };
    return { ok: false, error: { code: 'local_server_unreachable', message: 'Could not reach the local SillyNexus server. Is it still running?' } };
  } finally {
    end(whole);
  }
}

export async function requestModels(baseUrl: string, apiKey: string, signal: AbortSignal): Promise<CatalogResult> {
  try {
    const res = await call('/api/models', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl, apiKey }),
      signal,
    });
    const value = await res.json() as CatalogResult & { error?: { message?: string } };
    if (value.ok && value.catalog && Array.isArray(value.catalog.models)) return value;
    if (!value.ok && typeof value.message === 'string' && typeof value.code === 'string') return value;
    return { ok: false, code: res.status === 401 ? 'unauthorized' : 'bad_upstream_response', message: value.error?.message ?? 'Could not load the model catalogue. Check the connection and try again.' };
  } catch {
    return signal.aborted
      ? { ok: false, code: 'aborted', message: 'Model lookup stopped.' }
      : { ok: false, code: 'unreachable', message: 'Could not reach the SillyNexus server. Check the connection and try again.' };
  }
}

export async function requestModelProviders(baseUrl: string, model: string, signal: AbortSignal, apiKey = ''): Promise<ProviderResult> {
  try {
    const res = await call('/api/model-providers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl, model, ...(isOpenRouter(baseUrl) && apiKey ? { apiKey } : {}) }),
      signal,
    });
    const value = await res.json() as ProviderResult & { error?: { message?: string } };
    if (value.ok && value.discovery && Array.isArray(value.discovery.providers)) return value;
    if (!value.ok && typeof value.message === 'string' && typeof value.code === 'string') return value;
    return { ok: false, code: 'bad_upstream_response', message: value.error?.message ?? 'Could not load the provider list. Try again.' };
  } catch {
    return signal.aborted
      ? { ok: false, code: 'aborted', message: 'Provider lookup stopped.' }
      : { ok: false, code: 'unreachable', message: 'Could not reach the SillyNexus server. Check the connection and try again.' };
  }
}

let onUnauthorized: (() => void) | null = null;
/** Called whenever the server answers 401 (the session expired or was revoked). */
export function setUnauthorizedHandler(f: (() => void) | null): void {
  onUnauthorized = f;
}

const DEFAULT_CALL_TIMEOUT_MS = 30_000;
/** Whole stories and images, which a phone may send or fetch over a slow connection. */
const MEDIA_CALL_TIMEOUT_MS = 120_000;
/** The server starts programs for these and gives up by itself, with a reason. */
const PROGRAM_CALL_TIMEOUT_MS = 60_000;
/** A little more than the server waits for the image provider, so its explanation arrives. */
const IMAGE_CALL_TIMEOUT_MS = 330_000;
/** Checking, downloading, unpacking and copying a release, each with its own limit on the server. */
const UPDATE_CALL_TIMEOUT_MS = 600_000;

/** Which stored story format this page understands. A page left open across an update must not rewrite newer stories. */
export const CLIENT_HEADER = 'x-sillynexus-client', CLIENT_FORMAT = '2';

async function call(path: string, init: RequestInit = {}, timeoutMs = DEFAULT_CALL_TIMEOUT_MS): Promise<Response> {
  const signal = init.signal ?? (timeoutMs > 0 && typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined);
  const headers = new Headers(init.headers);
  headers.set(CLIENT_HEADER, CLIENT_FORMAT);
  const res = await fetch(path, { ...init, headers, ...(signal ? { signal } : {}), credentials: 'same-origin', cache: 'no-store', referrerPolicy: 'no-referrer' });
  if (res.status === 401 && path !== '/api/login') onUnauthorized?.();
  return res;
}

/** Same-origin authenticated fetch used by internal sync modules (e.g. Master Vault) so 401s trigger sign-out and timeouts apply. */
export async function apiFetch(path: string, init: RequestInit = {}, timeoutMs = DEFAULT_CALL_TIMEOUT_MS): Promise<Response> {
  return call(path, init, timeoutMs);
}

export interface Health {
  reachable: boolean;
  /** False when this server cannot set up other devices (no launcher); older servers do not say, so it reads true. */
  remote: boolean;
  serverKey: boolean;
  openRouterKey: boolean;
  openCodeKey: boolean;
  /** Somebody signed in to OpenCode from the app. */
  openCodeAccount: boolean;
  /** Endpoint that has a key saved on the server for a custom provider, or null. */
  customKeyUrl: string | null;
  /** The server's app version; null on servers older than 0.2.0. */
  version: string | null;
  /** The server checks GitHub for new releases. */
  updates: boolean;
  openRouterManagementKey: boolean;
  authRequired: boolean;
  session: boolean;
}

const UNREACHABLE: Health = { reachable: false, remote: false, serverKey: false, openRouterKey: false, openCodeKey: false, openCodeAccount: false, customKeyUrl: null, version: null, updates: false, openRouterManagementKey: false, authRequired: false, session: false };

export async function fetchHealth(): Promise<Health> {
  try {
    const res = await call('/api/health');
    if (!res.ok) return { ...UNREACHABLE, authRequired: res.status === 401 || res.status === 403 };
    const json = (await res.json()) as Partial<Record<keyof Health | 'ok' | 'auth', unknown>>;
    if (json.ok === false) return UNREACHABLE;
    const authRequired = json.auth === 'required';
    return { reachable: true, remote: json.remote !== false, serverKey: json.serverKey === true, openRouterKey: json.openRouterKey === true, openCodeKey: json.openCodeKey === true, openCodeAccount: json.openCodeAccount === true, customKeyUrl: typeof json.customKeyUrl === 'string' ? json.customKeyUrl : null, version: typeof json.version === 'string' ? json.version : null, updates: json.updates === true, openRouterManagementKey: json.openRouterManagementKey === true, authRequired, session: authRequired ? json.session === true : true };
  } catch {
    return { ...UNREACHABLE, session: true };
  }
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  try {
    const j = (await res.json()) as { error?: { message?: unknown } };
    return typeof j.error?.message === 'string' ? j.error.message : fallback;
  } catch {
    return fallback;
  }
}

export async function login(passphrase: string): Promise<{ ok: true } | { ok: false; message: string }> {
  try {
    const res = await call('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ passphrase }) });
    return res.ok ? { ok: true } : { ok: false, message: await errorOf(res, 'Sign-in failed.') };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export type ServerKeyProvider = 'nanogpt' | 'openrouter' | 'opencode' | 'custom';

/** Saves, replaces or removes (with null) a provider key in the server's .env.local. The key is never read back. */
export async function saveServerKey(apiKey: string | null, provider: ServerKeyProvider = 'nanogpt', baseUrl?: string): Promise<{ ok: true; saved: boolean } | { ok: false; message: string }> {
  try {
    const path = provider === 'nanogpt' ? '/api/server-key' : `/api/server-key?provider=${provider}`;
    const body = provider === 'custom' ? { apiKey, baseUrl } : { apiKey };
    const res = await call(path, apiKey === null ? { method: 'DELETE' } : { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not save the key.') };
    return { ok: true, saved: apiKey !== null };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

/** Saves, replaces or removes (with null) the OpenRouter management key. Never read back. */
export async function saveManagementKey(apiKey: string | null): Promise<{ ok: true; saved: boolean } | { ok: false; message: string }> {
  try {
    const path = '/api/server-key?provider=openrouter-management';
    const res = await call(path, apiKey === null ? { method: 'DELETE' } : { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ apiKey }) });
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not save the key.') };
    return { ok: true, saved: apiKey !== null };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

/** OpenRouter account credits via the server, which uses only its saved management key. */
export async function fetchOpenRouterCredits(): Promise<({ ok: true } & OpenRouterCredits) | { ok: false; message: string; retryAfterSeconds?: number }> {
  try {
    const res = await call('/api/openrouter-balance');
    if (!res.ok) {
      let retry: number | undefined;
      try {
        const j = (await res.clone().json()) as { error?: { retryAfterSeconds?: unknown } };
        if (typeof j.error?.retryAfterSeconds === 'number') retry = j.error.retryAfterSeconds;
      } catch { /* no detail */ }
      return { ok: false, message: await errorOf(res, 'Could not read the OpenRouter balance.'), ...(retry === undefined ? {} : { retryAfterSeconds: retry }) };
    }
    const j = (await res.json()) as Partial<OpenRouterCredits>;
    if (typeof j.totalCredits !== 'number' || typeof j.totalUsage !== 'number' || typeof j.remaining !== 'number') return { ok: false, message: 'The server returned an unexpected balance.' };
    return { ok: true, totalCredits: j.totalCredits, totalUsage: j.totalUsage, remaining: j.remaining };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

/** The OpenCode sign-in kept by the server. Its tokens never reach the browser. */
export interface OpenCodeAccountInfo {
  /** This device may connect and disconnect it. */
  manage: boolean;
  connected: boolean;
  /** OpenCode ended the sign-in, so only a new one helps. */
  ended: boolean;
  workspace: string | null;
  email: string | null;
  plan: GoPlan | null;
  /** Waiting to be approved on opencode.ai; `expiresIn` is in milliseconds. */
  signIn: { code: string; url: string; expiresIn: number } | null;
  problem: string | null;
}

/** Reads the OpenCode sign-in, starts one or stops waiting for it. Null on a server without this feature. */
export async function openCodeAccount(action: 'read' | 'start' | 'cancel'): Promise<{ ok: true; account: OpenCodeAccountInfo | null } | { ok: false; message: string }> {
  try {
    const res = await call(`/api/opencode-account${action === 'cancel' ? '?pending=1' : ''}`, { method: action === 'read' ? 'GET' : action === 'start' ? 'POST' : 'DELETE' }, 60_000);
    if (res.status === 404) return { ok: true, account: null };
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not reach OpenCode.') };
    return { ok: true, account: (await res.json()) as OpenCodeAccountInfo };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

/** Signs out of OpenCode. `told` is false when OpenCode could not be reached to end the sign-in there too. */
export async function disconnectOpenCode(): Promise<{ ok: true; told: boolean } | { ok: false; message: string }> {
  try {
    const res = await call('/api/opencode-account', { method: 'DELETE' });
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not disconnect the account.') };
    return { ok: true, told: ((await res.json()) as { told?: unknown }).told !== false };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

/** How much of an OpenCode Go subscription is used, via the server (the typed key, else the account, else the saved key). */
export async function fetchOpenCodeUsage(apiKey: string): Promise<({ ok: true } & GoLimits) | { ok: false; message: string }> {
  try {
    const res = await call('/api/opencode-usage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(apiKey ? { apiKey } : {}) });
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not read the usage limits.') };
    return { ok: true, ...((await res.json()) as GoLimits) };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export type { Balance } from './core/balance.ts';

/** NanoGPT balance via the server (uses the typed key, else the saved server key). */
export async function fetchBalance(apiKey: string): Promise<({ ok: true } & Balance) | { ok: false; message: string }> {
  try {
    const res = await call('/api/balance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(apiKey ? { apiKey } : {}) });
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not read the balance.') };
    return { ok: true, ...((await res.json()) as Balance) };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function logout(): Promise<void> {
  try {
    await call('/api/logout', { method: 'POST' });
  } catch {
    /* the session is dropped client-side anyway */
  }
}

export interface RemoteMeta {
  id: string;
  title: string;
  updatedAt: number;
  encrypted: boolean;
}

/** `deleted`: content-free tombstones of sealed stories deleted on the server (absent from older servers). */
export type LibraryList =
  | { ok: true; stories: RemoteMeta[]; conflicts: string[]; readableConflicts: string[]; deleted?: { id: string; at: number }[] }
  | { ok: false; status: number; message: string };

export async function listLibrary(): Promise<LibraryList> {
  try {
    const res = await call('/api/library');
    if (!res.ok) return { ok: false, status: res.status, message: await errorOf(res, 'Could not list the synced library.') };
    const j = (await res.json()) as { stories?: unknown; conflicts?: unknown; readableConflicts?: unknown; deleted?: unknown };
    const stories = Array.isArray(j.stories)
      ? j.stories
          .filter((s): s is RemoteMeta => !!s && typeof s.id === 'string' && typeof s.updatedAt === 'number')
          .map((s) => ({ id: s.id, title: String(s.title ?? ''), updatedAt: s.updatedAt, encrypted: s.encrypted === true }))
      : [];
    const conflicts = Array.isArray(j.conflicts) ? j.conflicts.filter((c): c is string => typeof c === 'string') : [];
    const readableConflicts = Array.isArray(j.readableConflicts) ? j.readableConflicts.filter((c): c is string => typeof c === 'string') : [];
    const deleted = Array.isArray(j.deleted)
      ? j.deleted
          .filter((d): d is { id: string; at: number } => !!d && typeof d.id === 'string' && typeof d.at === 'number')
          .map((d) => ({ id: d.id, at: d.at }))
      : [];
    return { ok: true, stories, conflicts, readableConflicts, deleted };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function getStory(id: string): Promise<{ ok: true; text: string } | { ok: false; status: number; message: string }> {
  try {
    const res = await call(`/api/library/${encodeURIComponent(id)}`, {}, MEDIA_CALL_TIMEOUT_MS);
    return res.ok ? { ok: true, text: await res.text() } : { ok: false, status: res.status, message: await errorOf(res, 'Could not download a story.') };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the SillyNexus server.' };
  }
}

/** `missing`: image ids the server still lacks (409 media_missing). */
export type PutResponse =
  | { ok: true; updatedAt: number; conflict?: { kept: 'incoming' | 'server'; copy: string } }
  | { ok: false; status: number; message: string; code?: string; missing?: string[] };

async function errorDetail(res: Response, fallback: string): Promise<{ message: string; code?: string; missing?: string[] }> {
  try {
    const j = (await res.json()) as { error?: { message?: unknown; code?: unknown; missing?: unknown } };
    const e = j.error;
    return {
      message: typeof e?.message === 'string' ? e.message : fallback,
      ...(typeof e?.code === 'string' ? { code: e.code } : {}),
      ...(Array.isArray(e?.missing) ? { missing: e.missing.filter((m): m is string => typeof m === 'string') } : {}),
    };
  } catch {
    return { message: fallback };
  }
}

const baseQuery = (base: number | undefined) => (base === undefined ? '' : `?base=${Math.trunc(base)}`);

export async function putStory(id: string, text: string, base: number | undefined, opts?: { migrate?: boolean }): Promise<PutResponse> {
  try {
    const query = opts?.migrate ? `${baseQuery(base)}${base === undefined ? '?' : '&'}migrate=1` : baseQuery(base);
    const res = await call(`/api/library/${encodeURIComponent(id)}${query}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: text }, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false, status: res.status, ...(await errorDetail(res, 'Could not upload a story.')) };
    const j = (await res.json()) as { updatedAt?: unknown; conflict?: { kept?: unknown; copy?: unknown } };
    const c = j.conflict;
    return {
      ok: true,
      updatedAt: typeof j.updatedAt === 'number' ? j.updatedAt : 0,
      ...(c && typeof c.copy === 'string' ? { conflict: { kept: c.kept === 'server' ? ('server' as const) : ('incoming' as const), copy: c.copy } } : {}),
    };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the SillyNexus server.' };
  }
}

type StdResult = { ok: true } | { ok: false; status: number; message: string };

const mediaUrl = (id: string, mediaId: string) => `/api/library/${encodeURIComponent(id)}/media/${encodeURIComponent(mediaId)}`;

/** Which of these encrypted image ids does the server not have? */
export async function missingMedia(id: string, ids: string[]): Promise<{ ok: true; missing: string[] } | { ok: false; status: number; message: string }> {
  try {
    const res = await call(`/api/library/${encodeURIComponent(id)}/media/missing`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) });
    if (!res.ok) return { ok: false, status: res.status, message: await errorOf(res, 'Could not compare synced images.') };
    const j = (await res.json()) as { missing?: unknown };
    if (!Array.isArray(j.missing)) return { ok: false, status: res.status, message: 'The server answered with an unexpected image list.' };
    return { ok: true, missing: j.missing.filter((m): m is string => typeof m === 'string') };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the SillyNexus server.' };
  }
}

/** Uploads one encrypted image blob. Immutable on the server: the same bytes again are a no-op. */
export async function putMedia(id: string, mediaId: string, bytes: Uint8Array): Promise<StdResult> {
  try {
    const res = await call(mediaUrl(id, mediaId), { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) }, MEDIA_CALL_TIMEOUT_MS);
    return res.ok ? { ok: true } : { ok: false, status: res.status, message: await errorOf(res, 'Could not upload an image.') };
  } catch {
    return unreachable;
  }
}

export async function getMedia(id: string, mediaId: string): Promise<{ ok: true; bytes: Uint8Array } | { ok: false; status: number; message: string }> {
  try {
    const res = await call(mediaUrl(id, mediaId), {}, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false, status: res.status, message: await errorOf(res, 'Could not download an image.') };
    return { ok: true, bytes: new Uint8Array(await res.arrayBuffer()) };
  } catch {
    return unreachable;
  }
}

const unreachable = { ok: false as const, status: 0, message: 'Could not reach the SillyNexus server.' };
// ---- Test lab (password-less, readable) -----------------------------------------------------------

const labUrl = (id: string) => `/api/lab/${encodeURIComponent(id)}`;

export async function listLab(): Promise<{ ok: true; stories: LabSummary[] } | { ok: false; status: number; message: string }> {
  try {
    const res = await call('/api/lab');
    if (!res.ok) return { ok: false, status: res.status, message: await errorOf(res, 'Could not list lab stories.') };
    const j = (await res.json()) as { stories?: unknown };
    return { ok: true, stories: Array.isArray(j.stories) ? (j.stories as LabSummary[]) : [] };
  } catch {
    return unreachable;
  }
}

export type LabGet = { ok: true; story: unknown; updatedAt: number; createdAt: number; media: string[] } | { ok: false; status: number; message: string };

export async function getLabStory(id: string): Promise<LabGet> {
  try {
    const res = await call(labUrl(id), {}, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false, status: res.status, message: await errorOf(res, 'Could not open the lab story.') };
    const j = (await res.json()) as { story?: unknown; updatedAt?: unknown; createdAt?: unknown; media?: unknown };
    return {
      ok: true,
      story: j.story,
      updatedAt: typeof j.updatedAt === 'number' ? j.updatedAt : 0,
      createdAt: typeof j.createdAt === 'number' ? j.createdAt : 0,
      media: Array.isArray(j.media) ? j.media.filter((m): m is string => typeof m === 'string') : [],
    };
  } catch {
    return unreachable;
  }
}

export async function putLabStory(id: string, story: unknown, base: number | null): Promise<{ ok: true; updatedAt: number } | { ok: false; status: number; message: string; code?: string }> {
  try {
    const res = await call(labUrl(id), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base, story }) }, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false, status: res.status, ...(await errorDetail(res, 'Could not save the lab story.')) };
    const j = (await res.json()) as { updatedAt?: unknown };
    return { ok: true, updatedAt: typeof j.updatedAt === 'number' ? j.updatedAt : 0 };
  } catch {
    return unreachable;
  }
}

export async function deleteLabStory(id: string): Promise<StdResult> {
  try {
    const res = await call(labUrl(id), { method: 'DELETE' });
    return res.ok ? { ok: true } : { ok: false, status: res.status, message: await errorOf(res, 'Could not delete the lab story.') };
  } catch {
    return unreachable;
  }
}

export async function putLabMedia(id: string, mediaId: string, bytes: Uint8Array): Promise<StdResult> {
  try {
    const res = await call(`${labUrl(id)}/media/${encodeURIComponent(mediaId)}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes) }, MEDIA_CALL_TIMEOUT_MS);
    return res.ok ? { ok: true } : { ok: false, status: res.status, message: await errorOf(res, 'Could not upload an image.') };
  } catch {
    return unreachable;
  }
}

export const labMediaUrl = (id: string, mediaId: string) => `${labUrl(id)}/media/${encodeURIComponent(mediaId)}`;
export const labTranscriptUrl = (id: string) => `${labUrl(id)}/transcript`;
export const labLogUrl = (id: string) => `${labUrl(id)}/log`;
export const telemetryLogUrl = (storyId: string) => `/api/telemetry/${encodeURIComponent(storyId)}`;

/** Appends one telemetry entry to the local server JSONL file (only called when opt-in persistToDisk is enabled). */
export async function postStoryTelemetry(storyId: string, entry: unknown): Promise<boolean> {
  try {
    const res = await call(telemetryLogUrl(storyId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(entry) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function deleteStoryTelemetry(storyId: string): Promise<boolean> {
  try {
    const res = await call(telemetryLogUrl(storyId), { method: 'DELETE' });
    return res.ok;
  } catch {
    return false;
  }
}

/** Best effort: failures are swallowed so logging never blocks play. */
export async function postLabLog(id: string, source: 'ui' | 'cli', events: LabEvent[]): Promise<boolean> {
  try {
    const res = await call(`${labUrl(id)}/log`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source, events }) });
    return res.ok;
  } catch {
    return false;
  }
}

// ---- Story Architect: Internal Web Browser & MCP Hub ---------------------------------------------

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchOutcome {
  ok: boolean;
  query: string;
  engine?: string;
  results?: WebSearchHit[];
  error?: string;
}

export interface WebBrowserImage {
  url: string;
  alt: string;
  width?: number;
  height?: number;
  source: 'og' | 'img' | 'link';
}

export interface WebBrowserPage {
  ok: boolean;
  url: string;
  title?: string;
  description?: string;
  status?: number;
  engine?: 'fast' | 'playwright';
  renderedJs?: boolean;
  jsFallbackReason?: string;
  headings?: string[];
  links?: Array<{ ref: string; text: string; url: string }>;
  images?: WebBrowserImage[];
  text?: string;
  agentSnapshot?: string;
  screenshotBase64?: string;
  error?: string;
}

export interface WebFetchedImage {
  ok: boolean;
  url: string;
  type?: string;
  bytes?: number;
  base64?: string;
  error?: string;
}

export async function webSearchBatch(queries: string[], maxResults = 6, signal?: AbortSignal): Promise<{ ok: true; results: WebSearchOutcome[] } | { ok: false; message: string }> {
  try {
    const res = await call('/api/web/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ queries, maxResults }),
      signal,
    });
    const j = (await res.json()) as { ok?: boolean; results?: WebSearchOutcome[]; error?: { message?: string } };
    if (res.ok && j.ok && Array.isArray(j.results)) return { ok: true, results: j.results };
    return { ok: false, message: j.error?.message ?? 'Web search failed.' };
  } catch (e) {
    return { ok: false, message: signal?.aborted ? 'Search cancelled.' : (e instanceof Error ? e.message : 'Could not reach server.') };
  }
}

export async function webBrowseBatch(urls: string[], opts: { renderJs?: boolean; maxChars?: number; signal?: AbortSignal } = {}): Promise<{ ok: true; pages: WebBrowserPage[] } | { ok: false; message: string }> {
  try {
    const res = await call('/api/web/browse', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ urls, renderJs: opts.renderJs === true, ...(opts.maxChars ? { maxChars: opts.maxChars } : {}) }),
      signal: opts.signal,
    });
    const j = (await res.json()) as { ok?: boolean; pages?: WebBrowserPage[]; error?: { message?: string } };
    if (res.ok && j.ok && Array.isArray(j.pages)) return { ok: true, pages: j.pages };
    return { ok: false, message: j.error?.message ?? 'Could not open URL.' };
  } catch (e) {
    return { ok: false, message: opts.signal?.aborted ? 'Browse cancelled.' : (e instanceof Error ? e.message : 'Could not reach server.') };
  }
}

export const webImagePreviewUrl = (url: string) => `/api/web/image-preview?url=${encodeURIComponent(url)}`;

export async function webFetchImagesBatch(urls: string[], signal?: AbortSignal): Promise<{ ok: true; images: WebFetchedImage[] } | { ok: false; message: string }> {
  try {
    const res = await call('/api/web/fetch-image', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ urls }),
      signal,
    });
    const j = (await res.json()) as { ok?: boolean; images?: WebFetchedImage[]; error?: { message?: string } };
    if (res.ok && j.ok && Array.isArray(j.images)) return { ok: true, images: j.images };
    return { ok: false, message: j.error?.message ?? 'Could not fetch image.' };
  } catch (e) {
    return { ok: false, message: signal?.aborted ? 'Image download cancelled.' : (e instanceof Error ? e.message : 'Could not reach server.') };
  }
}

export interface ClientMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ClientMcpResource {
  uri: string;
  name: string;
  description: string;
  mimeType?: string;
}

export interface ClientMcpServer {
  id: string;
  name: string;
  transport: 'stdio' | 'http';
  enabled: boolean;
  command?: string;
  args?: string[];
  cwd?: string;
  envKeys?: string[];
  url?: string;
  hasBearerToken?: boolean;
  headerKeys?: string[];
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error?: string;
  tools: ClientMcpTool[];
  resources: ClientMcpResource[];
  prompts: Array<{ name: string; description: string }>;
  logs: string[];
}

export interface SaveMcpServerInput {
  id?: string;
  name: string;
  transport: 'stdio' | 'http';
  enabled?: boolean;
  command?: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  url?: string;
  bearerToken?: string;
  headers?: Record<string, string>;
}

export async function listMcpServers(): Promise<{ ok: true; servers: ClientMcpServer[] } | { ok: false; message: string }> {
  try {
    const res = await call('/api/mcp/servers');
    const j = (await res.json()) as { ok?: boolean; servers?: ClientMcpServer[]; error?: { message?: string } };
    if (res.ok && j.ok && Array.isArray(j.servers)) return { ok: true, servers: j.servers };
    return { ok: false, message: j.error?.message ?? 'Could not load MCP servers.' };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function saveMcpServer(input: SaveMcpServerInput): Promise<{ ok: true; server: ClientMcpServer; servers: ClientMcpServer[] } | { ok: false; message: string }> {
  try {
    const res = await call('/api/mcp/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    });
    const j = (await res.json()) as { ok?: boolean; server?: ClientMcpServer; servers?: ClientMcpServer[]; error?: { message?: string } };
    if (res.ok && j.ok && j.server && Array.isArray(j.servers)) return { ok: true, server: j.server, servers: j.servers };
    return { ok: false, message: j.error?.message ?? 'Could not save MCP server.' };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function deleteMcpServer(id: string): Promise<{ ok: true; servers: ClientMcpServer[] } | { ok: false; message: string }> {
  try {
    const res = await call(`/api/mcp/servers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const j = (await res.json()) as { ok?: boolean; servers?: ClientMcpServer[]; error?: { message?: string } };
    if (res.ok && j.ok && Array.isArray(j.servers)) return { ok: true, servers: j.servers };
    return { ok: false, message: j.error?.message ?? 'Could not remove MCP server.' };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function connectMcpServer(id: string): Promise<{ ok: true; server: ClientMcpServer; servers: ClientMcpServer[] } | { ok: false; message: string }> {
  try {
    const res = await call(`/api/mcp/servers/${encodeURIComponent(id)}/connect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }, PROGRAM_CALL_TIMEOUT_MS);
    const j = (await res.json()) as { ok?: boolean; server?: ClientMcpServer; servers?: ClientMcpServer[]; error?: { message?: string } };
    if (res.ok && j.ok && j.server && Array.isArray(j.servers)) return { ok: true, server: j.server, servers: j.servers };
    return { ok: false, message: j.error?.message ?? 'Could not connect to MCP server.' };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function disconnectMcpServer(id: string): Promise<{ ok: true; servers: ClientMcpServer[] } | { ok: false; message: string }> {
  try {
    const res = await call(`/api/mcp/servers/${encodeURIComponent(id)}/disconnect`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    const j = (await res.json()) as { ok?: boolean; servers?: ClientMcpServer[]; error?: { message?: string } };
    if (res.ok && j.ok && Array.isArray(j.servers)) return { ok: true, servers: j.servers };
    return { ok: false, message: j.error?.message ?? 'Could not disconnect MCP server.' };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export interface McpBatchCallResult {
  ok: boolean;
  serverId?: string;
  tool?: string;
  text?: string;
  images?: Array<{ type: string; base64: string }>;
  isError?: boolean;
  error?: string;
}

export async function callMcpBatch(
  calls: Array<{ serverId: string; tool: string; args?: Record<string, unknown> }>,
  signal?: AbortSignal,
): Promise<{ ok: true; results: McpBatchCallResult[] } | { ok: false; message: string }> {
  try {
    const res = await call('/api/mcp/call', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ calls }),
      signal,
    });
    const j = (await res.json()) as { ok?: boolean; results?: McpBatchCallResult[]; error?: { message?: string } };
    if (res.ok && j.ok && Array.isArray(j.results)) return { ok: true, results: j.results };
    return { ok: false, message: j.error?.message ?? 'MCP tool call failed.' };
  } catch (e) {
    return { ok: false, message: signal?.aborted ? 'MCP call cancelled.' : (e instanceof Error ? e.message : 'Could not reach server.') };
  }
}

export interface ScaffoldMcpToolInput {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
  handlerCode: string;
}

export interface ScaffoldMcpRequest {
  name: string;
  description?: string;
  tools: ScaffoldMcpToolInput[];
  env?: Record<string, string>;
}

export async function scaffoldMcpServer(
  input: ScaffoldMcpRequest,
): Promise<{ ok: true; server: ClientMcpServer; servers: ClientMcpServer[]; scriptPath: string } | { ok: false; message: string }> {
  try {
    const res = await call('/api/mcp/scaffold', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }, PROGRAM_CALL_TIMEOUT_MS);
    const j = (await res.json()) as { ok?: boolean; server?: ClientMcpServer; servers?: ClientMcpServer[]; scriptPath?: string; error?: { message?: string } };
    if (res.ok && j.ok && j.server && Array.isArray(j.servers)) {
      return { ok: true, server: j.server, servers: j.servers, scriptPath: j.scriptPath ?? '' };
    }
    return { ok: false, message: j.error?.message ?? 'Could not build local MCP server.' };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function readMcpResource(
  serverId: string,
  uri: string,
  signal?: AbortSignal,
): Promise<{ ok: true; text?: string; image?: { type: string; base64: string } } | { ok: false; message: string }> {
  try {
    const res = await call('/api/mcp/read-resource', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ serverId, uri }),
      signal,
    });
    const j = (await res.json()) as { ok?: boolean; text?: string; image?: { type: string; base64: string }; error?: { message?: string } };
    if (res.ok && j.ok) return { ok: true, ...(j.text !== undefined ? { text: j.text } : {}), ...(j.image ? { image: j.image } : {}) };
    return { ok: false, message: j.error?.message ?? 'Could not read MCP resource.' };
  } catch (e) {
    return { ok: false, message: signal?.aborted ? 'Resource read cancelled.' : (e instanceof Error ? e.message : 'Could not reach server.') };
  }
}

const conflictUrl = (name: string) => `/api/library/conflicts/${encodeURIComponent(name)}`;

export async function readLibraryConflict(name: string): Promise<{ ok: true; text: string; revision: string } | { ok: false; status: number; message: string }> {
  try {
    const res = await call(conflictUrl(name), {}, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false, status: res.status, message: await errorOf(res, 'Could not read the conflict copy.') };
    const revision = (res.headers.get('etag') ?? '').replace(/^"|"$/g, '');
    return { ok: true, text: await res.text(), revision };
  } catch {
    return unreachable;
  }
}

export async function encryptLibraryConflict(name: string, text: string, revision: string): Promise<StdResult> {
  try {
    const res = await call(conflictUrl(name), { method: 'PUT', headers: { 'content-type': 'application/json', 'if-match': `"${revision}"` }, body: text }, MEDIA_CALL_TIMEOUT_MS);
    return res.ok ? { ok: true } : { ok: false, status: res.status, message: await errorOf(res, 'Could not store the encrypted conflict copy.') };
  } catch {
    return unreachable;
  }
}

export async function deleteLibraryConflict(name: string, revision: string): Promise<StdResult> {
  try {
    const res = await call(conflictUrl(name), { method: 'DELETE', headers: { 'if-match': `"${revision}"` } });
    return res.ok ? { ok: true } : { ok: false, status: res.status, message: await errorOf(res, 'Could not delete the conflict copy.') };
  } catch {
    return unreachable;
  }
}

export async function deleteStory(id: string, base: number | undefined): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  try {
    const res = await call(`/api/library/${encodeURIComponent(id)}${baseQuery(base)}`, { method: 'DELETE' });
    return res.ok ? { ok: true } : { ok: false, status: res.status, message: await errorOf(res, 'Could not delete a synced story.') };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the SillyNexus server.' };
  }
}
/** What the server found on the project's GitHub releases page. */
export interface UpdateStatus {
  current: string;
  latest: string | null;
  newer: boolean;
  notes: string;
  url: string | null;
  publishedAt: string | null;
  canInstall: boolean;
  installNote: string | null;
  checkedAt: string;
}

/** Asks the server for the latest release. `force` skips the server's six-hour cache. */
export async function fetchUpdateStatus(force = false): Promise<({ ok: true } & UpdateStatus) | { ok: false; message: string }> {
  try {
    const res = await call(force ? '/api/update?force=1' : '/api/update');
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not check for updates.') };
    return { ok: true, ...((await res.json()) as UpdateStatus) };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

/** Downloads and installs the latest release; the server then restarts itself. */
export async function installUpdate(): Promise<{ ok: true; version: string } | { ok: false; message: string }> {
  try {
    const res = await call('/api/update', { method: 'POST' }, UPDATE_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not install the update.') };
    const j = (await res.json()) as { version?: unknown };
    return { ok: true, version: typeof j.version === 'string' ? j.version : '' };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

/** Other-device access as the server sees it (see server/remote.ts). */
export interface RemoteStatus {
  launcher: boolean;
  passphraseSet: boolean;
  noAuth: boolean;
  appPort: number;
  bindHost: string;
  manualHosts: string[];
  lan: { enabled: boolean; port: number; addresses: string[]; urls: string[]; fingerprint: string | null; addressChanged: boolean };
  tailscale: { installed: boolean; state: string | null; dnsName: string | null; https: boolean; servedOn: number | null; busy: number[]; enabled: boolean; url: string | null };
  envOverrides: string[];
  pendingRestart: boolean;
}

export async function fetchRemoteStatus(): Promise<({ ok: true } & RemoteStatus) | { ok: false; message: string }> {
  try {
    const res = await call('/api/remote');
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not read the other-device settings.') };
    const j = (await res.json()) as Partial<RemoteStatus>;
    return { ok: true, ...(j as RemoteStatus), noAuth: j.noAuth === true };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function applyRemote(body: { lan?: boolean; tailscale?: boolean; lanPort?: number; passphrase?: string; noAuth?: boolean; clearPassphrase?: boolean }): Promise<{ ok: true; restarting: boolean; tailscaleUrl: string | null } | { ok: false; message: string; enableUrl?: string }> {
  try {
    const res = await call('/api/remote', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, PROGRAM_CALL_TIMEOUT_MS);
    if (!res.ok) {
      const j = (await res.clone().json().catch(() => ({}))) as { error?: { enableUrl?: unknown } };
      const enableUrl = typeof j.error?.enableUrl === 'string' ? j.error.enableUrl : undefined;
      return { ok: false, message: await errorOf(res, 'Could not save the other-device settings.'), enableUrl };
    }
    const j = (await res.json()) as { restarting?: unknown; tailscaleUrl?: unknown };
    return { ok: true, restarting: j.restarting === true, tailscaleUrl: typeof j.tailscaleUrl === 'string' ? j.tailscaleUrl : null };
  } catch {
    return { ok: false, message: 'Could not reach the SillyNexus server.' };
  }
}

// ---------- Passwordless synced stories (/api/plain-stories/*) ----------

export interface RemotePlainStoryMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  turns: number;
  cover?: string;
}

export async function listPlainStories(): Promise<{ ok: true; stories: RemotePlainStoryMeta[]; deleted: Array<{ id: string; at: number }> } | { ok: false; status: number; message: string }> {
  try {
    const res = await call('/api/plain-stories');
    if (!res.ok) return { ok: false, status: res.status, message: await errorOf(res, 'Could not list stories on the server.') };
    const j = (await res.json()) as { stories?: unknown; deleted?: unknown };
    const stories = Array.isArray(j.stories)
      ? j.stories.filter((s): s is RemotePlainStoryMeta => !!s && typeof s.id === 'string' && typeof s.updatedAt === 'number')
      : [];
    const deleted = Array.isArray(j.deleted)
      ? j.deleted.filter((d): d is { id: string; at: number } => !!d && typeof d.id === 'string' && typeof d.at === 'number')
      : [];
    return { ok: true, stories, deleted };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function getPlainStory(id: string): Promise<{ ok: true; story: unknown } | { ok: false; status: number; message: string }> {
  try {
    const res = await call(`/api/plain-stories/${encodeURIComponent(id)}`, {}, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false, status: res.status, message: await errorOf(res, 'Could not load story from server.') };
    const j = (await res.json()) as { story?: unknown };
    return { ok: true, story: j.story };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function putPlainStory(
  id: string,
  story: unknown,
  force = false,
  base?: number | null,
): Promise<{ ok: true; updatedAt: number } | { ok: false; status: number; message: string }> {
  try {
    const res = await call(`/api/plain-stories/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ story, ...(force ? { force: true } : {}), ...(base !== undefined ? { base } : {}) }),
    }, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false, status: res.status, message: await errorOf(res, 'Could not save story to server.') };
    const j = (await res.json()) as { updatedAt?: number };
    return { ok: true, updatedAt: typeof j.updatedAt === 'number' ? j.updatedAt : Date.now() };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the SillyNexus server.' };
  }
}

/** `at` is when it was deleted here, if that was earlier: a version saved elsewhere after that is kept (409). */
export async function deletePlainStory(id: string, at?: number): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  try {
    const res = await call(`/api/plain-stories/${encodeURIComponent(id)}${at === undefined ? '' : `?at=${Math.trunc(at)}`}`, { method: 'DELETE' });
    return res.ok ? { ok: true } : { ok: false, status: res.status, message: await errorOf(res, 'Could not delete story from server.') };
  } catch {
    return { ok: false, status: 0, message: 'Could not reach the SillyNexus server.' };
  }
}

export async function missingPlainMedia(storyId: string, ids: string[]): Promise<{ ok: true; missing: string[] } | { ok: false; status: number }> {
  try {
    const res = await call(`/api/plain-stories/${encodeURIComponent(storyId)}/media/missing`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) return { ok: false, status: res.status };
    const j = (await res.json()) as { missing?: unknown };
    return { ok: true, missing: Array.isArray(j.missing) ? j.missing.filter((x): x is string => typeof x === 'string') : [] };
  } catch {
    return { ok: false, status: 0 };
  }
}

export async function putPlainMedia(storyId: string, mediaId: string, type: string, bytes: Uint8Array): Promise<boolean> {
  try {
    const res = await call(`/api/plain-stories/${encodeURIComponent(storyId)}/media/${encodeURIComponent(mediaId)}`, {
      method: 'PUT',
      headers: { 'content-type': type || 'application/octet-stream' },
      body: bytes as BodyInit,
    }, MEDIA_CALL_TIMEOUT_MS);
    return res.ok;
  } catch {
    return false;
  }
}

export async function getPlainMedia(storyId: string, mediaId: string): Promise<{ type: string; bytes: Uint8Array } | null> {
  try {
    const res = await call(`/api/plain-stories/${encodeURIComponent(storyId)}/media/${encodeURIComponent(mediaId)}`, {}, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return null;
    const type = res.headers.get('content-type') || 'image/png';
    return { type, bytes: new Uint8Array(await res.arrayBuffer()) };
  } catch {
    return null;
  }
}

// ---------- Passwordless synced Character Library (/api/plain-characters/*) ----------

export interface PlainCharacters { characters: unknown[]; mediaIndex: Array<{ id: string; type: string }>; updatedAt: number }

export async function getPlainCharacters(): Promise<{ ok: true; data: PlainCharacters | null } | { ok: false }> {
  try {
    const res = await call('/api/plain-characters', {}, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false };
    const j = (await res.json()) as { data?: PlainCharacters | null };
    return { ok: true, data: j.data ?? null };
  } catch {
    return { ok: false };
  }
}

/**
 * `base` is the date of the server's copy that this one continues, null for none. When the server holds another one it keeps
 * it and answers with it in `theirs` (null: it holds none).
 */
export async function putPlainCharacters(data: PlainCharacters & { base: number | null }): Promise<{ ok: true } | { ok: false; theirs?: PlainCharacters | null }> {
  try {
    const res = await call('/api/plain-characters', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data),
    }, MEDIA_CALL_TIMEOUT_MS);
    if (res.ok) return { ok: true };
    if (res.status !== 412) return { ok: false };
    return { ok: false, theirs: ((await res.json()) as { data?: PlainCharacters | null }).data ?? null };
  } catch {
    return { ok: false };
  }
}

export async function missingPlainCharMedia(ids: string[]): Promise<string[]> {
  try {
    const res = await call('/api/plain-characters/media/missing', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) return ids;
    const j = (await res.json()) as { missing?: unknown };
    return Array.isArray(j.missing) ? j.missing.filter((x): x is string => typeof x === 'string') : ids;
  } catch {
    return ids;
  }
}

export async function putPlainCharMedia(mediaId: string, type: string, bytes: Uint8Array): Promise<boolean> {
  try {
    const res = await call(`/api/plain-characters/media/${encodeURIComponent(mediaId)}`, {
      method: 'PUT',
      headers: { 'content-type': type || 'application/octet-stream' },
      body: bytes as BodyInit,
    }, MEDIA_CALL_TIMEOUT_MS);
    return res.ok;
  } catch {
    return false;
  }
}

export async function getPlainCharMedia(mediaId: string): Promise<{ type: string; bytes: Uint8Array } | null> {
  try {
    const res = await call(`/api/plain-characters/media/${encodeURIComponent(mediaId)}`, {}, MEDIA_CALL_TIMEOUT_MS);
    if (!res.ok) return null;
    return { type: res.headers.get('content-type') || 'image/png', bytes: new Uint8Array(await res.arrayBuffer()) };
  } catch {
    return null;
  }
}

/** Optional on-demand BYOK image generation (OpenAI-compatible /images/generations). Never called automatically per turn. */
export async function requestGenerateImage(
  baseUrl: string,
  apiKey: string,
  model: string,
  prompt: string,
  size: '512x512' | '512x768' | '768x1024' | '1024x1024' | '1024x1536' | '1536x1024' = '1024x1536',
  signal?: AbortSignal,
): Promise<{ ok: true; type: string; data: string } | { ok: false; message: string }> {
  try {
    const res = await call('/api/generate-image', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ baseUrl, apiKey, model, prompt, size }),
      signal,
    }, IMAGE_CALL_TIMEOUT_MS);
    if (!res.ok) return { ok: false, message: await errorOf(res, 'Could not generate the image.') };
    const j = (await res.json()) as { type?: unknown; data?: unknown };
    if (typeof j.type !== 'string' || typeof j.data !== 'string') return { ok: false, message: 'Unexpected image response.' };
    return { ok: true, type: j.type, data: j.data };
  } catch {
    if (signal?.aborted) return { ok: false, message: 'Image generation stopped.' };
    return { ok: false, message: 'The connection to the SillyNexus server was lost before the image arrived. Try again.' };
  }
}
