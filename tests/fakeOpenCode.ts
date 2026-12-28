import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';

/**
 * A loopback stand-in for OpenCode: its Console sign-in, its limits, its model list and its replies. The shapes and rules follow its
 * documentation, its own client and the public answers of the live service on 2026-12-28. Nothing here is a real account or key.
 */
export const OC_KEY = 'oc_sk_synthetic_opencode_key';
const DAY = 86_400_000;

type Json = Record<string, unknown>;
interface Seen { method: string; url: string; headers: IncomingHttpHeaders; body: Json }
interface Grant { refresh: string; access: Set<string> }

const model = (id: string, name: string, extra: Json = {}): Json => ({
  id, object: 'model', name, canonical_id: `${/deepseek/.test(id) ? 'deepseek' : 'moonshot'}/${id}`, type: 'chat', description: 'Synthetic.', open_weights: true,
  modalities: { input: ['text'], output: ['text'] },
  capabilities: { temperature: true, top_p: true, tools: { supported: true }, reasoning: { supported: true, effort: ['high', 'max'] }, structured_output: true },
  api: { 'chat-completions': { capabilities: { tools: { choice: ['auto', 'none', 'required', 'tool'] } } } },
  limit: { context: 1_000_000, output: 384_000 },
  cost: { text: { input: { price: 0.66, cache: { read: 0.022 } }, output: { price: 1.98 } } },
  go: { monthly_usage: { go: 15, 'go-plus': 60 }, training: false, zdr: true }, ...extra,
});
/** DeepSeek doubles its price on weekdays, 01:00–04:00 and 06:00–10:00 UTC. */
export const PEAK = [{ factor: 2, when: { utc_days: { in: ['mon', 'tue', 'wed', 'thu', 'fri'] }, any: [
  { all: [{ utc_hours: { gte: '01:00' } }, { utc_hours: { lt: '04:00' } }] }, { all: [{ utc_hours: { gte: '06:00' } }, { utc_hours: { lt: '10:00' } }] },
] } }];
const DEEPSEEK = model('deepseek-v4-pro', 'DeepSeek V4 Pro', {
  cost: { text: { input: { price: 0.66, cache: { read: 0.022 } }, output: { price: 1.98 } }, multipliers: PEAK },
});
/** Refuses a temperature and only takes automatic function calls, as several Go models do. */
const KIMI = model('kimi-k3.5', 'Kimi K3.5', {
  capabilities: { temperature: false, top_p: false, tools: { supported: true }, reasoning: { supported: true, effort: null } },
  api: { 'chat-completions': { capabilities: { tools: { choice: ['auto'] } } } },
});

export class FakeOpenCode {
  readonly seen: Seen[] = [];
  /** What the user does on the approval page. */
  approval: 'wait' | 'approve' | 'deny' | 'expire' | 'slow' = 'wait';
  /** Where the approval page is. The live service gives a relative address. */
  page = '/console/device?user_code=WDJB-MJHT';
  /** Milliseconds between polls that OpenCode asks for. */
  intervalMs = 20;
  /** Seconds a code or an access token lasts. */
  codeLife = 900;
  tokenLife = 3600;
  workspaces = [{ id: 'wrk_play', name: 'Synthetic play', plan: 'go-plus' as string | null }];
  /** Tokens name the workspace that was chosen on the approval page. A sign-in for the whole account names none. */
  chosen: string | null = 'wrk_play';
  /** The workspace allows models served from outside Europe and the United States. */
  global = false;
  /** Answers every reply request with this instead. */
  refusal: { status: number; body: Json; headers?: Record<string, string> } | null = null;
  /** Why a workspace without a plan is refused. */
  reason = 'none';
  /** Percent of the 5-hour limit used. */
  used = 42;
  /** How OpenCode pays for a reply. */
  billing: Json = { billing_source: 'go-plus', list_cost: 0.03, allowance: 0.0005 };
  reply = 'Rain taps on the dome.';
  /** Holds sign-in answers until released, to overlap requests. */
  hold: Promise<void> | null = null;
  down = false;
  /** Sees each request before it is answered. */
  onAsk: ((s: Seen) => void) | null = null;
  /** Every token ever given, access and renewal in turns. */
  readonly issued: string[] = [];
  private readonly grants: Grant[] = [];
  private count = 0;

  asked = (part: string) => this.seen.filter((s) => s.url.includes(part));
  /** OpenCode or the user ended every sign-in, for example from another device. */
  endAll = () => { this.grants.length = 0; };
  /** The access tokens stop working, but the sign-in goes on. */
  expireAccess = () => { for (const g of this.grants) g.access.clear(); };

  /** Answers a request to OpenCode. False when the address is not one of its own. */
  async handle(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
    const url = req.url ?? '';
    if (!url.startsWith('/console/') && !url.startsWith('/inference/')) return false;
    if (this.down) { req.socket.destroy(); return true; }
    let text = '';
    for await (const c of req) text += String(c);
    const body = (text && req.headers['content-type']?.includes('json') ? JSON.parse(text) : {}) as Json;
    const seen = { method: req.method ?? '', url, headers: req.headers, body };
    this.seen.push(seen);
    this.onAsk?.(seen);
    if (this.hold) await this.hold;
    const { status, body: answer, headers } = this.answer(url.split('?')[0]!, body, req.headers);
    res.statusCode = status;
    for (const [k, v] of Object.entries(headers ?? {})) res.setHeader(k, v);
    if (status === 200 && body.stream) {
      const { choices, usage } = answer as { choices: [{ message: { content: string } }]; usage: Json };
      res.setHeader('content-type', 'text/event-stream');
      res.end(`data: ${JSON.stringify({ model: body.model, choices: [{ index: 0, delta: { content: choices[0].message.content }, finish_reason: 'stop' }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`);
      return true;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(answer));
    return true;
  }

  private issue(grant: Grant): { status: number; body: Json } {
    const n = ++this.count, access = `synthetic-access-token-${n}`;
    grant.refresh = `synthetic-renewal-token-${n}`;
    grant.access.add(access);
    this.issued.push(access, grant.refresh);
    return { status: 200, body: { access_token: access, refresh_token: grant.refresh, token_type: 'Bearer', expires_in: this.tokenLife, ...(this.chosen ? { org_id: this.chosen } : {}) } };
  }

  private answer(path: string, body: Json, headers: IncomingHttpHeaders): { status: number; body: unknown; headers?: Record<string, string> } {
    const refuse = (status: number, error: string) => ({ status, body: { error } });
    if (path === '/console/auth/device/code') {
      return { status: 200, body: { device_code: 'synthetic-device-code', user_code: 'WDJB-MJHT', verification_uri: '/console/device', verification_uri_complete: this.page, expires_in: this.codeLife, interval: this.intervalMs / 1000 } };
    }
    if (path === '/console/auth/device/token') {
      if (body.grant_type === 'refresh_token') {
        const grant = this.grants.find((g) => g.refresh === body.refresh_token);
        // A renewal token works once. Using an old one again ends the sign-in it belongs to.
        if (!grant) { this.endAll(); return refuse(400, 'invalid_grant'); }
        grant.access.clear();
        return this.issue(grant);
      }
      if (this.approval === 'approve') {
        this.approval = 'wait';
        const grant: Grant = { refresh: '', access: new Set() };
        this.grants.push(grant);
        return this.issue(grant);
      }
      return refuse(400, { wait: 'authorization_pending', deny: 'access_denied', expire: 'expired_token', slow: 'slow_down' }[this.approval]);
    }
    if (path === '/console/auth/oauth/revoke') {
      const at = this.grants.findIndex((g) => g.refresh === body.token);
      if (at >= 0) this.grants.splice(at, 1);
      return { status: 200, body: {} };
    }

    const key = headers.authorization?.replace('Bearer ', ''), signedIn = this.grants.some((g) => g.access.has(key ?? ''));
    if (path === '/inference/go/v1/models' && !key) return { status: 200, body: { object: 'list', data: [DEEPSEEK, KIMI] } };
    if (!signedIn && key !== OC_KEY) return { status: 401, body: { type: 'error', error: { type: 'AuthError', message: `Invalid credentials ${key}` } } };
    if (path === '/inference/go/v1/models') return { status: 200, body: { object: 'list', data: this.global ? [DEEPSEEK, KIMI] : [KIMI] } };
    if (path === '/console/api/user') return { status: 200, body: { id: 'usr_1', email: 'player@example.test' } };
    if (path === '/console/api/orgs') return { status: 200, body: this.workspaces.map(({ id, name }) => ({ id, name })) };
    const org = headers['x-org-id'] ?? headers['x-opencode-org-id'], plan = signedIn ? this.workspaces.find((w) => w.id === org)?.plan : 'go';
    if (path === '/console/api/go/status') return { status: 200, body: { product: plan ?? 'none' } };
    if (!plan) return { status: 403, body: { type: 'error', error: { type: 'EntitlementError', message: 'OpenCode Go subscription required.' }, metadata: { reason: this.reason } } };
    if (path === '/inference/go/v1/usage') {
      const at = (ms: number) => new Date(Date.now() + ms).toISOString();
      return { status: 200, body: { usage: {
        rolling: { status: 'ok', percent: this.used, resetsAt: at(DAY / 8) }, weekly: { status: 'ok', percent: 17, resetsAt: at(3 * DAY) }, monthly: { status: 'ok', percent: 9, resetsAt: at(20 * DAY) },
      } } };
    }
    if (path !== '/inference/go/openai/v1/chat/completions') return { status: 404, body: {} };
    if (this.refusal) return this.refusal;
    if (!headers['x-opencode-session']) return { status: 400, body: { type: 'error', error: { type: 'MissingSessionID', message: 'x-opencode-session is required.' } } };
    if (body.model === 'deepseek-v4-pro' && signedIn && !this.global) return { status: 403, body: { type: 'error', error: { type: 'RegionError', message: 'Not available in your regions.' } } };
    const picking = JSON.stringify(body.messages).includes('Choose visual layers');
    return { status: 200, body: {
      model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: picking ? '{"foreground":"none","background":"simple:hall"}' : this.reply }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280, cost: this.billing.billing_source === 'balance' ? this.billing.list_cost : 0,
        opencode: { ...this.billing, tokens: { input: 400, output: 80, reasoning: 0, cache_read: 800, cache_write_5m: 0, cache_write_1h: 0 } } },
    } };
  }
}
