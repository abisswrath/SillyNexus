import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type AppOptions } from '../server/app.ts';
import { OpenCodeAccount, type AccountStatus } from '../server/openCodeAccount.ts';
import { FakeOpenCode, OC_KEY } from './fakeOpenCode.ts';

const cleanup: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const done of cleanup.splice(0)) done();
});
async function listen(s: Server) {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  cleanup.push(() => { s.closeAllConnections(); s.close(); });
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
}

/** SillyNexus against a stand-in for OpenCode. Everything the browser is told is checked for tokens at the end of each test. */
async function rig(options: AppOptions = {}, place?: (dir: string) => string) {
  const oc = new FakeOpenCode();
  const origin = await listen(createServer((req, res) => void oc.handle(req, res)));
  const dir = mkdtempSync(join(tmpdir(), 'sn-opencode-'));
  const file = place?.(dir) ?? join(dir, '.env.opencode.json');
  const open = () => new OpenCodeAccount({ file, name: 'SillyNexus/9.9.9', usage: `${origin}/inference/go/v1/usage`, console: `${origin}/console` });
  const baseUrl = `${origin}/inference/go/openai/v1`;
  const app = await listen(createApp({ distDir: 'dist', dataDir: join(dir, 'data'), version: '9.9.9', upstreamTimeoutMs: 5000, openCodeHosts: ['127.0.0.1'], openCodeGoUrl: baseUrl, openCodeAccount: open(), ...options }));
  const told: string[] = [];
  const call = async (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) => {
    const r = await fetch(app + path, { method, signal, headers: { origin: app, ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await r.text();
    told.push(text);
    return { status: r.status, json: JSON.parse(text) as any };
  };
  const status = async () => (await call('/api/opencode-account')).json as AccountStatus & { manage: boolean };
  const until = async (ok: (s: AccountStatus) => boolean) => {
    await expect.poll(async () => ok(await status()), { timeout: 5000, interval: 20 }).toBe(true);
    return status();
  };
  const signIn = async () => {
    expect((await call('/api/opencode-account', 'POST')).status).toBe(200);
    oc.approval = 'approve';
    return until((s) => s.connected && !s.signIn);
  };
  const ask = (apiKey?: string, signal?: AbortSignal) => call('/api/generate', 'POST', { baseUrl, apiKey, body: { model: 'kimi-k3.5', messages: [{ role: 'user', content: 'Go' }] } }, {}, signal);
  cleanup.push(() => {
    rmSync(dir, { recursive: true, force: true });
    for (const token of oc.issued) expect(told.join('\n')).not.toContain(token);
  });
  return { oc, origin, file, open, baseUrl, call, status, until, signIn, ask, renewals: () => oc.asked('/device/token').filter((s) => s.body.grant_type === 'refresh_token').length };
}
type Rig = Awaited<ReturnType<typeof rig>>;
const later = (hours: number) => vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + hours * 3_600_000 });
const bearer = (t: Rig, part: string) => t.oc.asked(part).at(-1)!.headers;

describe('signing in to OpenCode', () => {
  it('waits for the approval, stays signed in after a restart, and plays with the subscription', async () => {
    const t = await rig({ openCodeApiKey: OC_KEY });
    expect(await t.status()).toMatchObject({ connected: false, ended: false, manage: true, signIn: null, problem: null });
    const { json } = await t.call('/api/opencode-account', 'POST');
    expect(json.signIn).toMatchObject({ code: 'WDJB-MJHT', url: `${t.origin}/console/device?user_code=WDJB-MJHT` });
    // Its own name: SillyNexus never signs in as OpenCode or another program.
    expect(t.oc.seen[0]).toMatchObject({ body: { client_id: 'sillynexus', supports_org_scope: true }, headers: { 'user-agent': 'SillyNexus/9.9.9' } });
    t.oc.approval = 'approve';
    expect(await t.until((s) => s.connected && !s.signIn)).toMatchObject({ workspace: 'Synthetic play', email: 'player@example.test', plan: 'go-plus', problem: null });
    expect((await t.call('/api/health')).json.openCodeAccount).toBe(true);
    const restarted = t.open();
    expect([restarted.connected, restarted.workspace, restarted.plan]).toEqual([true, 'Synthetic play', 'go-plus']);

    // The account goes before the saved key, and a key typed for this visit before both.
    const signedIn = { authorization: `Bearer ${t.oc.issued.at(-2)}`, 'x-opencode-org-id': 'wrk_play', 'user-agent': 'SillyNexus/9.9.9' };
    expect((await t.ask()).json).toMatchObject({ ok: true, content: t.oc.reply });
    expect(bearer(t, '/chat/completions')).toMatchObject(signedIn);
    expect((await t.call('/api/opencode-usage', 'POST', {})).json).toMatchObject({ ok: true, plan: 'go-plus', workspace: 'Synthetic play', rolling: { percent: 42, limited: false } });
    expect(bearer(t, '/go/v1/usage')).toMatchObject(signedIn);
    const list = (await t.call('/api/models', 'POST', { baseUrl: t.baseUrl })).json.catalog;
    expect([list.models.map((m: { id: string }) => m.id), list.blocked]).toEqual([['kimi-k3.5'], ['DeepSeek V4 Pro']]);
    expect(t.oc.asked('/go/v1/models').some((s) => s.headers.authorization === signedIn.authorization && s.headers['x-opencode-org-id'] === 'wrk_play')).toBe(true);
    await t.call('/api/generate-image', 'POST', { baseUrl: t.baseUrl, prompt: 'A lamp', model: 'synthetic-image' });
    expect(bearer(t, '/images/generations')).toMatchObject(signedIn);
    await t.ask(OC_KEY);
    expect(bearer(t, '/chat/completions').authorization).toBe(`Bearer ${OC_KEY}`);
    expect(bearer(t, '/chat/completions')['x-opencode-org-id']).toBeUndefined();
  });

  it('renews one time for any number of replies, and has the new sign-in on disk before using it', async () => {
    const t = await rig();
    await t.signIn();
    const saved: boolean[] = [];
    t.oc.onAsk = (s) => { if (s.url.includes('/chat/')) saved.push(readFileSync(t.file, 'utf8').includes(s.headers.authorization!.slice(7))); };
    later(2);
    expect((await Promise.all([t.ask(), t.ask(), t.ask(), t.ask()])).map((r) => r.json.ok)).toEqual([true, true, true, true]);
    expect([t.renewals(), saved]).toEqual([1, [true, true, true, true]]);
    // An old renewal token would end the sign-in, so this only works with the one on disk.
    later(2);
    expect((await t.open().credential())?.key).toBe(t.oc.issued.at(-2));
    // The app is still running with the sign-in that was just renewed elsewhere. It takes the one on disk.
    expect((await t.ask()).json.ok).toBe(true);
    expect(t.renewals()).toBe(2);
    // A reply that arrives while the new sign-in is still being written waits for it.
    const account = t.open();
    let early: Promise<boolean> | undefined;
    account.onToken = () => { early ??= account.credential().then((c) => readFileSync(t.file, 'utf8').includes(c!.key)); };
    later(2);
    await account.credential();
    expect(await early).toBe(true);
  });

  it('asks again one time when OpenCode refuses the sign-in, and says when it has ended', async () => {
    const t = await rig();
    await t.signIn();
    for (const [path, ask] of [
      ['/chat/completions', () => t.ask()], ['/go/v1/usage', () => t.call('/api/opencode-usage', 'POST', {})], ['/go/v1/models', () => t.call('/api/models', 'POST', { baseUrl: t.baseUrl })],
    ] as const) {
      const before = t.oc.asked(path).filter((s) => s.headers.authorization).length;
      t.oc.expireAccess();
      expect((await ask()).json.ok, path).toBe(true);
      expect(t.oc.asked(path).filter((s) => s.headers.authorization).length - before, path).toBe(2);
    }
    t.oc.endAll();
    const r = await t.ask();
    // Never 401: the browser would take that as SillyNexus itself signing it out.
    expect([r.status, r.json.error.message]).toEqual([502, 'OpenCode ended your sign-in. Sign in again in Settings → Connection.']);
    expect(await t.status()).toMatchObject({ connected: false, ended: true, workspace: 'Synthetic play' });
    expect((await t.ask()).json.error).toMatchObject({ code: 'no_key', message: expect.stringContaining('ended your sign-in') });
    expect(t.open().wasEnded).toBe(true);
  });

  it('goes on with the saved key when the sign-in has ended', async () => {
    const t = await rig({ openCodeApiKey: OC_KEY });
    await t.signIn();
    t.oc.endAll();
    expect((await t.ask()).json).toMatchObject({ ok: true, content: t.oc.reply });
    expect(bearer(t, '/chat/completions').authorization).toBe(`Bearer ${OC_KEY}`);
    // The key may belong to another workspace than the account did.
    expect(bearer(t, '/chat/completions')['x-opencode-org-id']).toBeUndefined();
  });

  it('sends nothing for a reply that is stopped while the sign-in is renewed', async () => {
    const t = await rig();
    await t.signIn();
    let go = () => {};
    later(2);
    t.oc.hold = new Promise((r) => { go = r; });
    const stop = new AbortController(), reply = t.ask(undefined, stop.signal).catch(() => 'stopped');
    await expect.poll(t.renewals).toBe(1);
    stop.abort();
    expect(await reply).toBe('stopped');
    await new Promise((r) => setTimeout(r, 100));
    t.oc.hold = null;
    go();
    await new Promise((r) => setTimeout(r, 200));
    expect(t.oc.asked('/chat/completions')).toEqual([]);
    // What was renewed meanwhile is not wasted.
    expect([(await t.ask()).json.ok, t.renewals()]).toEqual([true, 1]);
  });

  it('keeps the sign-in while OpenCode cannot be reached', async () => {
    const t = await rig();
    await t.signIn();
    t.oc.down = true;
    // A token about to run out still works, so failing to renew it early is no problem. An expired one is.
    later(0.95);
    expect((await t.open().credential())?.key).toBe(t.oc.issued.at(-2));
    later(1);
    expect((await t.ask()).json.error).toMatchObject({ code: 'upstream_unreachable', message: expect.stringContaining('Could not reach OpenCode to renew your sign-in') });
    t.oc.down = false;
    expect((await t.ask()).json.ok).toBe(true);
  });

  it('explains a sign-in that was denied, expired or cancelled, and polls no faster than it is told', async () => {
    const t = await rig();
    const polls = () => t.oc.asked('/device/token').length;
    for (const [approval, problem] of [['deny', 'denied'], ['expire', 'expired before it was approved']] as const) {
      await t.call('/api/opencode-account', 'POST');
      t.oc.approval = approval;
      expect((await t.until((s) => !s.signIn)).problem).toContain(problem);
    }
    // Starting again clears what went wrong before.
    t.oc.approval = 'slow';
    expect((await t.call('/api/opencode-account', 'POST')).json.problem).toBeNull();
    const before = polls();
    await expect.poll(polls).toBe(before + 1);
    await new Promise((r) => setTimeout(r, 200));
    expect(polls()).toBe(before + 1);
    expect((await t.call('/api/opencode-account?pending=1', 'DELETE')).json).toMatchObject({ connected: false, signIn: null, problem: null });
  });

  it('ends an approval that arrives after it was cancelled', async () => {
    const t = await rig();
    let go = () => {};
    await t.call('/api/opencode-account', 'POST');
    t.oc.hold = new Promise((r) => { go = r; });
    t.oc.approval = 'approve';
    const before = t.oc.asked('/device/token').length;
    await expect.poll(() => t.oc.asked('/device/token').length).toBeGreaterThan(before);
    await t.call('/api/opencode-account?pending=1', 'DELETE');
    go();
    await expect.poll(() => t.oc.asked('/oauth/revoke').length).toBe(1);
    expect(await t.status()).toMatchObject({ connected: false, signIn: null });
    expect(existsSync(t.file)).toBe(false);
  });

  it('keeps the current account until another one is approved, then ends it at OpenCode', async () => {
    const t = await rig();
    await t.signIn();
    const [, first] = t.oc.issued;
    t.oc.workspaces = [{ id: 'wrk_other', name: 'Synthetic other', plan: null }];
    t.oc.chosen = 'wrk_other';
    await t.call('/api/opencode-account', 'POST');
    expect(await t.status()).toMatchObject({ connected: true, workspace: 'Synthetic play', signIn: { code: 'WDJB-MJHT' } });
    expect(bearer(t, '/device/token')['user-agent']).toBe('SillyNexus/9.9.9');
    t.oc.approval = 'approve';
    expect(await t.until((s) => s.connected && !s.signIn)).toMatchObject({ workspace: 'Synthetic other', plan: 'none' });
    await expect.poll(() => t.oc.asked('/oauth/revoke').map((s) => s.body.token)).toEqual([first]);
  });

  it('uses the workspace that has Go when the sign-in is for the whole account', async () => {
    const t = await rig();
    t.oc.chosen = null;
    t.oc.workspaces = [{ id: 'wrk_work', name: 'Synthetic work', plan: null }, { id: 'wrk_home', name: 'Synthetic home', plan: 'go' }];
    expect(await t.signIn()).toMatchObject({ workspace: 'Synthetic home', plan: 'go' });
    await t.ask();
    expect(bearer(t, '/chat/completions')['x-opencode-org-id']).toBe('wrk_home');
  });

  it('tells a missing plan from a paused one, and notices when it is bought', async () => {
    const t = await rig();
    t.oc.workspaces[0]!.plan = null;
    expect((await t.signIn()).plan).toBe('none');
    t.oc.workspaces[0]!.plan = 'go';
    later(0.01);
    expect((await t.status()).plan).toBe('go');
    t.oc.workspaces[0]!.plan = null;
    t.oc.reason = 'paused';
    later(0.5);
    expect((await t.status()).plan).toBe('go');
    expect((await t.call('/api/opencode-usage', 'POST', {})).json.error.message).toMatch(/^OpenCode Go is paused/);
  });

  it('forgets the account on this computer and ends it at OpenCode', async () => {
    const t = await rig();
    await t.signIn();
    expect((await t.call('/api/opencode-account', 'DELETE')).json).toEqual({ ok: true, told: true });
    expect([existsSync(t.file), await t.status()]).toMatchObject([false, { connected: false, ended: false, workspace: null }]);
    expect((await t.ask()).json.error.code).toBe('no_key');
    await t.signIn();
    t.oc.down = true;
    expect((await t.call('/api/opencode-account', 'DELETE')).json).toEqual({ ok: true, told: false });
    expect(existsSync(t.file)).toBe(false);
  });

  it('lets only this computer connect an account while there is no passphrase', async () => {
    const t = await rig();
    await t.signIn();
    const phone = { 'x-forwarded-for': '100.64.0.9' };
    expect((await t.call('/api/opencode-account', 'GET', undefined, phone)).json).toMatchObject({ connected: true, manage: false, workspace: 'Synthetic play', email: null });
    for (const method of ['POST', 'DELETE']) expect((await t.call('/api/opencode-account', method, undefined, phone)).status, method).toBe(403);
    for (const method of ['GET', 'POST', 'DELETE']) expect((await t.call('/api/opencode-account', method, undefined, { origin: 'https://evil.test' })).status, method).toBe(403);
    expect((await t.status()).connected).toBe(true);
    const locked = await rig({ passphrase: 'synthetic long passphrase' });
    expect((await locked.call('/api/opencode-account')).status).toBe(401);
  });

  it('never offers an approval page outside OpenCode', async () => {
    const t = await rig();
    for (const page of ['https://opencode.ai.evil.test/device', `http://someone@${new URL(t.origin).host}/device`, 'javascript:alert(1)']) {
      t.oc.page = page;
      expect((await t.call('/api/opencode-account', 'POST')).status, page).toBe(502);
    }
    expect((await t.status()).signIn).toBeNull();
  });

  it('says when the sign-in cannot be saved, and asks for a new one when the file is damaged', async () => {
    // A file stands where the folder should be.
    const t = await rig({}, (dir) => { writeFileSync(join(dir, 'taken'), ''); return join(dir, 'taken', '.env.opencode.json'); });
    expect((await t.signIn()).problem).toContain('could not be saved on this computer');
    expect((await t.ask()).json.ok).toBe(true);
    // It is saved as soon as that is possible, without waiting for the next renewal.
    rmSync(join(t.file, '..'));
    expect((await t.until((s) => !s.problem)).connected).toBe(true);
    expect(t.open().connected).toBe(true);
    const damaged = await rig();
    writeFileSync(damaged.file, '{"access":"half');
    expect([damaged.open().connected, damaged.open().wasEnded]).toEqual([false, true]);
  });
});
