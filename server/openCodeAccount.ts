/**
 * A real OpenCode sign-in, so a Go or Go Plus subscription works without an API key. It is the device flow of OpenCode Console that
 * OpenCode itself and OpenClaw use: the app shows a code, the user approves it on opencode.ai and picks a workspace there.
 *
 * The tokens stay in one file beside .env.local, go only to OpenCode and never reach a browser. The renewal token works once, and
 * using it twice ends the sign-in: renewals never run in parallel, and the new token is on disk before anything else happens.
 */
import { readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import type { GoPlan } from '../src/core/openCode.ts';
import { atomicWriteFile } from './fsStore.ts';

type Dict = Record<string, unknown>;
const dict = (v: unknown): Dict => (v && typeof v === 'object' && !Array.isArray(v) ? v as Dict : {});
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

export const OPENCODE_CONSOLE = 'https://opencode.ai/console';
/** The name SillyNexus signs in under. Only this client can renew or end its sign-ins. */
const CLIENT_ID = 'sillynexus';
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
/** Renewed this early, so a token does not run out during a long reply. */
const RENEW_EARLY_MS = 5 * 60_000;
/** A sign-in that could not be written is tried again after this long. */
const SAVE_AGAIN_MS = 2000;
/** The workspace name and plan are read again when they are older than this, or sooner when a plan was missing and may have been bought. */
const DETAILS_TTL_MS = 10 * 60_000;
const NO_PLAN_TTL_MS = 5_000;

const isPlan = (v: unknown): v is GoPlan => v === 'go' || v === 'go-plus' || v === 'go-teams' || v === 'none';

interface Tokens { access: string; refresh: string; expires: number; renewAt: number; org: string | null }
interface Saved extends Tokens { workspace: string | null; email: string | null; plan: GoPlan | null }

export interface AccountStatus {
  connected: boolean;
  /** OpenCode ended the sign-in, so only a new one helps. */
  ended: boolean;
  workspace: string | null;
  email: string | null;
  plan: GoPlan | null;
  /** A sign-in waiting to be approved on opencode.ai. Given in milliseconds left, because the browser's clock may differ. */
  signIn: { code: string; url: string; expiresIn: number } | null;
  /** Why the last sign-in did not finish, or what needs attention. */
  problem: string | null;
}
interface Pending { code: string; url: string; expiresAt: number; stop: AbortController }

const token = (v: unknown): string | null => (typeof v === 'string' && /^[\x21-\x7e]{8,8192}$/.test(v) ? v : null);
const orgId = (v: unknown): string | null => (typeof v === 'string' && /^[\w-]{1,128}$/.test(v) ? v : null);

function readTokens(b: Dict): Tokens | null {
  const access = token(b.access_token), refresh = token(b.refresh_token), life = Number(b.expires_in) * 1000, now = Date.now();
  if (!access || !refresh || !(life > 0)) return null;
  return { access, refresh, expires: now + life, renewAt: now + life - Math.min(RENEW_EARLY_MS, life / 2), org: orgId(b.org_id) };
}

export class OpenCodeAccount {
  /** Told about every new token, so none ends up in a story or a log. */
  onToken: (token: string) => void = () => {};
  private readonly file: string;
  private readonly name: string;
  private readonly console: string;
  private readonly usage: string;
  private saved: Saved | null = null;
  /** The workspace of a sign-in that OpenCode ended. */
  private ended: string | null = null;
  private problem: string | null = null;
  private unsaved = false;
  private pending: Pending | null = null;
  private renewing: Promise<Saved | null> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private saveAgain: ReturnType<typeof setTimeout> | undefined;
  private describedAt = 0;

  /** `console` and `usage` replace OpenCode's own addresses in tests. */
  constructor(options: { file: string; name: string; usage: string; console?: string }) {
    this.file = options.file;
    this.name = options.name;
    this.console = options.console ?? OPENCODE_CONSOLE;
    this.usage = options.usage;
    ({ saved: this.saved, ended: this.ended } = this.load());
  }

  get connected(): boolean { return this.saved !== null; }
  /** Nobody is signed in because OpenCode ended the sign-in. */
  get wasEnded(): boolean { return !this.saved && this.ended !== null; }
  get plan(): GoPlan | null { return this.saved?.plan ?? null; }
  get workspace(): string | null { return this.saved?.workspace ?? null; }
  secrets(): string[] { return this.saved ? [this.saved.access, this.saved.refresh] : []; }

  async status(): Promise<AccountStatus> {
    if (this.saved && !this.pending && Date.now() - this.describedAt > (this.saved.plan === 'none' ? NO_PLAN_TTL_MS : DETAILS_TTL_MS)) await this.describe();
    const { saved, ended, pending } = this;
    return {
      connected: !!saved, ended: this.wasEnded, workspace: saved ? saved.workspace : ended || null, email: saved?.email ?? null, plan: saved?.plan ?? null,
      signIn: pending && { code: pending.code, url: pending.url, expiresIn: pending.expiresAt - Date.now() },
      problem: this.unsaved ? 'The sign-in could not be saved on this computer, so it is lost when SillyNexus restarts. Check that its folder can be written to.' : this.problem,
    };
  }

  /** Asks OpenCode for a code to approve. The current account, if any, stays until the new sign-in is approved. */
  async start(): Promise<{ ok: true } | { ok: false; message: string }> {
    let r: { status: number; body: Dict };
    try { r = await this.post('/auth/device/code', { supports_org_scope: true }); } catch {
      return { ok: false, message: 'Could not reach OpenCode. Check your connection and try again.' };
    }
    const device = text(r.body.device_code), code = text(r.body.user_code), life = Number(r.body.expires_in) * 1000, every = Number(r.body.interval) * 1000;
    const url = this.approvalPage(text(r.body.verification_uri_complete) || text(r.body.verification_uri));
    if (r.status !== 200 || !device || !code || !url || !(life > 0)) return { ok: false, message: 'OpenCode did not start the sign-in. Try again later, or use an API key.' };
    this.cancel();
    this.problem = null;
    this.pending = { code, url, expiresAt: Date.now() + life, stop: new AbortController() };
    void this.wait(this.pending, device, every > 0 ? every : 5000);
    return { ok: true };
  }

  cancel(): void {
    this.pending?.stop.abort();
    this.pending = null;
  }

  /** Forgets the sign-in here first, then ends it at OpenCode. False when OpenCode could not be told. */
  async disconnect(): Promise<boolean> {
    this.cancel();
    const { saved } = this;
    this.saved = this.ended = this.problem = null;
    await this.store();
    return !saved || this.revoke(saved.refresh);
  }

  /**
   * What a request to OpenCode carries, renewed when it is about to expire or OpenCode has just refused it. Null when nobody is
   * signed in. Throws when it has to be renewed and OpenCode cannot be reached.
   */
  async credential(refused?: string): Promise<{ key: string; headers: Record<string, string> } | null> {
    let at = this.saved;
    // A renewed sign-in is in memory a moment before it is on disk, so a renewal under way is always waited for.
    if (at && (this.renewing || at.access === refused || Date.now() >= at.renewAt)) {
      const usable = at.access !== refused && Date.now() < at.expires;
      this.renewing ??= this.renew().finally(() => { this.renewing = null; });
      try { at = await this.renewing; } catch (e) { if (!usable) throw e; }
    }
    return at && { key: at.access, headers: at.org ? { 'x-opencode-org-id': at.org } : {} };
  }

  private async renew(): Promise<Saved | null> {
    // Another SillyNexus using this folder may have renewed it already. An older file is one that could not be written.
    const disk = this.load().saved;
    if (disk && this.saved && disk.refresh !== this.saved.refresh && disk.expires > this.saved.expires) {
      this.keep(disk);
      if (Date.now() < disk.renewAt) return disk;
    }
    const at = this.saved;
    if (!at) return null;
    let r: { status: number; body: Dict };
    try { r = await this.post('/auth/device/token', { grant_type: 'refresh_token', refresh_token: at.refresh }); } catch {
      throw new Error('Could not reach OpenCode to renew your sign-in. Check your connection and try again.');
    }
    const tokens = readTokens(r.body);
    if (!tokens && r.body.error !== 'invalid_grant') throw new Error('OpenCode could not renew your sign-in right now. Try again in a moment.');
    const now = this.saved;
    // Disconnected, or replaced by a new sign-in, while this ran.
    if (now?.refresh !== at.refresh) {
      if (tokens) void this.revoke(tokens.refresh);
      return now;
    }
    if (tokens) this.keep({ ...now, ...tokens, org: tokens.org ?? now.org });
    else {
      this.saved = null;
      this.ended = now.workspace ?? '';
    }
    await this.store();
    return this.saved;
  }

  /** Waits for the approval, no faster than OpenCode asks. The browser may be closed or asleep meanwhile. */
  private async wait(pending: Pending, device: string, every: number): Promise<void> {
    const { signal } = pending.stop;
    const end = (problem: string) => {
      if (this.pending !== pending) return;
      this.pending = null;
      this.problem = problem;
    };
    while (Date.now() < pending.expiresAt) {
      await pause(every, undefined, { signal, ref: false }).catch(() => undefined);
      if (signal.aborted) return;
      let r: { status: number; body: Dict };
      try { r = await this.post('/auth/device/token', { grant_type: DEVICE_GRANT, device_code: device }); } catch { continue; }
      const tokens = readTokens(r.body);
      if (tokens) {
        if (!signal.aborted) return this.adopt(tokens, pending);
        // Cancelled while the approval was on its way, so nobody will use it.
        void this.revoke(tokens.refresh);
        return;
      }
      const error = text(r.body.error);
      if (error === 'slow_down') every += 5000;
      else if (error === 'access_denied') return end('The sign-in was denied in OpenCode.');
      else if (error === 'expired_token') break;
      else if (error !== 'authorization_pending' && r.status < 500 && r.status !== 429) return end(`OpenCode refused the sign-in${error ? ` (${error.slice(0, 60)})` : ''}. Try again, or use an API key.`);
    }
    end('The code expired before it was approved. Start again to get a new one.');
  }

  private async adopt(tokens: Tokens, pending: Pending): Promise<void> {
    const before = this.saved;
    this.keep({ ...tokens, workspace: null, email: null, plan: null });
    await this.store();
    if (before) void this.revoke(before.refresh);
    await this.describe();
    if (this.pending === pending) this.pending = null;
  }

  private keep(next: Saved): void {
    this.saved = next;
    this.ended = null;
    this.onToken(next.access);
    this.onToken(next.refresh);
  }

  /** The names behind the tokens. Everything works without them, so nothing here can fail. */
  private async describe(): Promise<void> {
    let at: Saved | null = this.saved;
    try { await this.credential(); at = this.saved; } catch { return; }
    if (!at) return;
    const { access, refresh } = at;
    const [user, orgs] = await Promise.all([this.get(`${this.console}/api/user`, access), this.get(`${this.console}/api/orgs`, access)]);
    const list = (Array.isArray(orgs?.body) ? orgs.body : []).map(dict).filter((o) => orgId(o.id));
    let org = at.org, plan = org ? await this.planOf(access, org) : null;
    // A sign-in for the whole account names no workspace: use the one that has Go.
    for (const o of org ? [] : list.slice(0, 10)) {
      plan = await this.planOf(access, String(o.id));
      if (plan !== 'none' || !org) org = String(o.id);
      if (plan && plan !== 'none') break;
    }
    if (this.saved?.refresh !== refresh) return;
    this.describedAt = Date.now();
    this.saved = {
      ...this.saved, org, plan: plan ?? this.saved.plan,
      workspace: text(list.find((o) => o.id === org)?.name).slice(0, 100) || this.saved.workspace, email: text(dict(user?.body).email).slice(0, 200) || this.saved.email,
    };
    await this.store();
  }

  /** The limits say whether there is a plan at all (documented). Its name comes from the page OpenCode shows it on, which may change. */
  private async planOf(access: string, org: string): Promise<GoPlan | null> {
    const [limits, standing] = await Promise.all([
      this.get(this.usage, access, { 'x-opencode-org-id': org }), this.get(`${this.console}/api/go/status`, access, { 'x-org-id': org }),
    ]);
    // A plan that is paused or unpaid is refused too, but it is there.
    if (limits?.status === 403 && ['', 'none'].includes(text(dict(dict(limits.body).metadata).reason))) return 'none';
    const { product } = dict(standing?.body);
    return isPlan(product) && product !== 'none' ? product : limits?.status === 200 || limits?.status === 403 ? 'go' : null;
  }

  private load(): { saved: Saved | null; ended: string | null } {
    let raw: string;
    try { raw = readFileSync(this.file, 'utf8'); } catch { return { saved: null, ended: null }; }
    let f: Dict = {};
    try { f = dict(JSON.parse(raw)); } catch { /* Damaged: the user has to sign in again. */ }
    const access = token(f.access), refresh = token(f.refresh);
    if (!access || !refresh) return { saved: null, ended: text(f.workspace) };
    return { ended: null, saved: {
      access, refresh, expires: Number(f.expires) || 0, renewAt: Number(f.renewAt) || 0, org: orgId(f.org),
      workspace: text(f.workspace) || null, email: text(f.email) || null, plan: isPlan(f.plan) ? f.plan : null,
    } };
  }

  /** Writes what is true when its turn comes, so the last change always wins. */
  private store(): Promise<void> {
    this.writing = this.writing.then(async () => {
      const { saved, ended } = this;
      clearTimeout(this.saveAgain);
      try {
        if (saved || ended !== null) await atomicWriteFile(this.file, `${JSON.stringify(saved ?? { ended: true, workspace: ended }, null, 2)}\n`, { mode: 0o600, fsync: true });
        else await rm(this.file, { force: true });
        this.unsaved = false;
      } catch {
        this.unsaved = saved !== null;
        // What is on disk is out of date: a spent renewal token would end the sign-in after a restart.
        this.saveAgain = setTimeout(() => void this.store(), SAVE_AGAIN_MS).unref();
      }
    });
    return this.writing;
  }

  /** The page to approve on must be OpenCode's own. */
  private approvalPage(link: string): string | null {
    if (!link) return null;
    try {
      const u = new URL(link, `${this.console}/`);
      return u.origin === new URL(this.console).origin && !u.username && !u.password ? u.href : null;
    } catch { return null; }
  }

  private async revoke(refresh: string): Promise<boolean> {
    try { return (await this.post('/auth/oauth/revoke', { token: refresh, token_type_hint: 'refresh_token' }, 5000)).status === 200; } catch { return false; }
  }

  /** Redirects are never followed: codes and tokens go to OpenCode only. */
  private async post(path: string, fields: Dict, timeoutMs = 20_000): Promise<{ status: number; body: Dict }> {
    const r = await fetch(`${this.console}${path}`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': this.name }, body: JSON.stringify({ client_id: CLIENT_ID, ...fields }),
    });
    return { status: r.status, body: dict(await r.json().catch(() => null)) };
  }

  private async get(url: string, access: string, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown } | null> {
    try {
      const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { accept: 'application/json', 'user-agent': this.name, authorization: `Bearer ${access}`, ...headers } });
      return { status: r.status, body: await r.json().catch(() => null) as unknown };
    } catch { return null; }
  }
}
