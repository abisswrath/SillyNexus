import { afterEach, describe, expect, it } from 'vitest';
import { once } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import type { RequestListener, Server } from 'node:http';
import { createServer as createHttpsServer, request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.ts';
import { resolveConfig } from '../server/auth.ts';
import { createRemoteControl, ensureLanCert, lanAddresses } from '../server/remote.ts';
import type { RemoteDeps } from '../server/remote.ts';
import { certCovers, createSelfSigned } from '../server/selfsigned.ts';
import { parseServe, pickServePort, serveOnTailnet, tailscaleInfo } from '../server/tailscale.ts';
import type { Runner } from '../server/tailscale.ts';

const PASS = 'synthetic remote passphrase';
const servers: Server[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) { s.closeAllConnections(); s.close(); }
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const DNS = 'my-pc.tail1234.ts.net';
/** The shape `tailscale serve status --json` prints (1.9x+): 443 used by another app, nothing else. */
const SERVE_OTHER = { TCP: { 443: { HTTPS: true } }, Web: { [`${DNS}:443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:4173' } } } } };
const STATUS = { BackendState: 'Running', Self: { DNSName: `${DNS}.` }, CertDomains: [DNS] };

function fakeTailscale(status: unknown, serve: unknown, onServe: (args: string[]) => { code: number; stdout?: string; stderr?: string; timedOut?: boolean } = () => ({ code: 0 })) {
  const calls: string[][] = [];
  const run: Runner = async (args) => {
    calls.push(args);
    if (args[0] === 'status') return { code: 0, stdout: JSON.stringify(status), stderr: '', timedOut: false };
    if (args[0] === 'serve' && args[1] === 'status') return { code: 0, stdout: JSON.stringify(serve), stderr: '', timedOut: false };
    const r = onServe(args);
    return { code: r.code, stdout: r.stdout ?? '', stderr: r.stderr ?? '', timedOut: r.timedOut ?? false };
  };
  return { run, calls };
}

function deps(over: Partial<RemoteDeps> = {}) {
  const saved: Record<string, string | undefined> = {};
  let restarted = 0;
  const d: RemoteDeps = {
    appPort: 5173, bindHost: '127.0.0.1', manualHosts: [], running: { lanPort: null, tailscaleHost: null },
    passphraseSet: false, launcher: false, lanCertAddresses: [], lanFingerprint: null, tailscale: null,
    persist: async (n, v) => { saved[n] = v; }, envOverrides: [], restart: () => { restarted++; }, addresses: () => ['192.168.1.20'],
    ...over,
  };
  return { d, saved, restarts: () => restarted };
}

describe('home-network certificate', () => {
  it('covers the given addresses and names, verifies, and is renewed when they change', async () => {
    const c = createSelfSigned(['192.168.1.20', 'localhost']);
    const x = new X509Certificate(c.cert);
    expect(x.subjectAltName).toBe('IP Address:192.168.1.20, DNS:localhost');
    expect(x.verify(x.publicKey)).toBe(true);
    expect(certCovers(c.cert, ['192.168.1.20'])).toBe(true);
    expect(certCovers(c.cert, ['192.168.1.21'])).toBe(false);
    expect(certCovers(c.cert, ['192.168.1.20'], new Date(Date.now() + 380 * 86_400_000))).toBe(false);

    const dir = await mkdtemp(join(tmpdir(), 'sn-tls-'));
    dirs.push(dir);
    const a = ensureLanCert(dir, ['192.168.1.20']);
    expect(ensureLanCert(dir, ['192.168.1.20']).cert).toBe(a.cert);
    const b = ensureLanCert(dir, ['10.0.0.5']);
    expect(b.cert).not.toBe(a.cert);
    expect(await readFile(join(dir, 'lan-cert.pem'), 'utf8')).toBe(b.cert);
  });

  it('lists only private IPv4 addresses', () => {
    const nic = (address: string, internal = false) => ({ address, family: 'IPv4' as const, internal, netmask: '', mac: '', cidr: null });
    expect(lanAddresses({
      wifi: [nic('192.168.1.20'), { ...nic('fe80::1'), family: 'IPv6' as const, scopeid: 0 }],
      lo: [nic('127.0.0.1', true)],
      tailscale: [nic('100.101.102.103')],
      eth: [nic('10.8.0.2'), nic('172.20.1.1'), nic('172.32.0.1'), nic('169.254.3.4')],
      'vEthernet (WSL)': [nic('172.30.176.1')],
    })).toEqual(['192.168.1.20', '10.8.0.2', '172.20.1.1']);
    expect(lanAddresses({ 'vEthernet (Default Switch)': [nic('172.30.176.1')] })).toEqual(['172.30.176.1']);
  });
});

describe('Tailscale', () => {
  it('reads serve status: ours, busy and free ports', () => {
    expect(parseServe(SERVE_OTHER, DNS, 5173)).toEqual({ servedOn: null, busy: [443] });
    const both = { TCP: { 443: {}, 8443: {} }, Web: { ...SERVE_OTHER.Web, [`${DNS}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:5173' } } } } };
    expect(parseServe(both, DNS, 5173)).toEqual({ servedOn: 8443, busy: [443] });
    expect(parseServe({}, DNS, 5173)).toEqual({ servedOn: null, busy: [] });
  });

  it('reports state and picks a free port, never replacing another app', async () => {
    const { run } = fakeTailscale(STATUS, SERVE_OTHER);
    const info = await tailscaleInfo(run, 5173);
    expect(info).toEqual({ installed: true, state: 'Running', dnsName: DNS, https: true, servedOn: null, busy: [443] });
    expect(pickServePort(info)).toBe(8443);
    expect(await tailscaleInfo(null, 5173)).toMatchObject({ installed: false });
    const out = fakeTailscale({ BackendState: 'NeedsLogin', Self: {} }, {});
    expect(await tailscaleInfo(out.run, 5173)).toMatchObject({ installed: true, state: 'NeedsLogin', dnsName: null });
  });

  it('passes on the link when Serve must be allowed for the tailnet first', async () => {
    const { run } = fakeTailscale(STATUS, {}, () => ({ code: -1, timedOut: true, stdout: 'Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=abc\n' }));
    expect(await serveOnTailnet(run, 5173, 443)).toMatchObject({ ok: false, enableUrl: 'https://login.tailscale.com/f/serve?node=abc' });
  });
});

describe('remote settings', () => {
  it('requires a passphrase for the home network and Tailscale, and allows the Tailscale host', () => {
    const env = (v: Record<string, string>) => (n: string) => v[n];
    expect(() => resolveConfig(env({ SILLYNEXUS_LAN: 'on' }))).toThrow(/requires SILLYNEXUS_PASSPHRASE/);
    expect(() => resolveConfig(env({ SILLYNEXUS_TAILSCALE_HOST: `${DNS}:8443` }))).toThrow(/requires SILLYNEXUS_PASSPHRASE/);
    expect(() => resolveConfig(env({ SILLYNEXUS_LAN: 'on', SILLYNEXUS_LAN_PORT: '5173', SILLYNEXUS_PASSPHRASE: PASS }))).toThrow(/LAN_PORT/);
    const cfg = resolveConfig(env({ SILLYNEXUS_LAN: 'on', SILLYNEXUS_TAILSCALE_HOST: `${DNS}:8443`, SILLYNEXUS_PASSPHRASE: PASS, SILLYNEXUS_ALLOWED_HOSTS: 'nas.local' }));
    expect(cfg).toMatchObject({ host: '127.0.0.1', lanPort: 5443, tailscaleHost: `${DNS}:8443`, allowedHosts: ['nas.local', `${DNS}:8443`], remote: true });
  });

  it('asks for a passphrase, then saves the home network and restarts through the launcher', async () => {
    const a = deps();
    expect(await createRemoteControl(a.d).apply({ lan: true })).toMatchObject({ ok: false, message: expect.stringMatching(/passphrase/) });
    expect(await createRemoteControl(a.d).apply({ lan: true, passphrase: 'short' })).toMatchObject({ ok: false });
    const b = deps({ launcher: true });
    expect(await createRemoteControl(b.d).apply({ lan: true, passphrase: `  ${PASS}  ` })).toEqual({ ok: true, restarting: true, tailscaleUrl: null });
    expect(b.saved).toEqual({ SILLYNEXUS_PASSPHRASE: PASS, SILLYNEXUS_LAN: 'on', SILLYNEXUS_LAN_PORT: undefined, SILLYNEXUS_TAILSCALE_HOST: undefined });
    await new Promise((r) => setTimeout(r, 1200));
    expect(b.restarts()).toBe(1);
    const locked = deps({ passphraseSet: true, envOverrides: ['SILLYNEXUS_LAN'] });
    expect(await createRemoteControl(locked.d).apply({ lan: true })).toMatchObject({ ok: false, message: expect.stringContaining('SILLYNEXUS_LAN') });
  });

  it('publishes on a free Tailscale port and removes only its own publication', async () => {
    const ts = fakeTailscale(STATUS, SERVE_OTHER);
    const a = deps({ passphraseSet: true, tailscale: ts.run });
    expect(await createRemoteControl(a.d).apply({ tailscale: true })).toEqual({ ok: true, restarting: false, tailscaleUrl: `https://${DNS}:8443` });
    expect(ts.calls).toContainEqual(['serve', '--bg', '--https=8443', 'http://127.0.0.1:5173']);
    expect(a.saved.SILLYNEXUS_TAILSCALE_HOST).toBe(`${DNS}:8443`);

    const ours = { TCP: { 443: {}, 8443: {} }, Web: { ...SERVE_OTHER.Web, [`${DNS}:8443`]: { Handlers: { '/': { Proxy: 'http://127.0.0.1:5173' } } } } };
    const ts2 = fakeTailscale(STATUS, ours);
    const b = deps({ passphraseSet: true, tailscale: ts2.run, running: { lanPort: null, tailscaleHost: `${DNS}:8443` } });
    const st = await createRemoteControl(b.d).status();
    expect(st.tailscale).toMatchObject({ enabled: true, url: `https://${DNS}:8443` });
    expect(st.pendingRestart).toBe(false);
    expect(await createRemoteControl(b.d).apply({ tailscale: false })).toMatchObject({ ok: true });
    expect(ts2.calls).toContainEqual(['serve', '--https=8443', 'off']);
    expect(ts2.calls.some((c) => c.includes('--https=443'))).toBe(false);
    expect(b.saved.SILLYNEXUS_TAILSCALE_HOST).toBeUndefined();

    const noHttps = deps({ passphraseSet: true, tailscale: fakeTailscale({ ...STATUS, CertDomains: [] }, {}).run });
    expect(await createRemoteControl(noHttps.d).apply({ tailscale: true })).toMatchObject({ ok: false, enableUrl: 'https://login.tailscale.com/admin/dns' });
  });
});

describe('remote routes and the HTTPS listener', () => {
  it('serves the setup only to this computer without a passphrase, and refuses other sites', async () => {
    const { d } = deps();
    const app = createApp({ distDir: 'dist', remote: createRemoteControl(d) });
    servers.push(app);
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const origin = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
    const st = await (await fetch(`${origin}/api/remote`, { headers: { origin } })).json();
    expect(st).toMatchObject({ ok: true, passphraseSet: false, lan: { enabled: false, port: 5443, addresses: ['192.168.1.20'] }, tailscale: { installed: false } });
    expect((await fetch(`${origin}/api/remote`, { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"lan":true}' })).status).toBe(403);
    expect((await fetch(`${origin}/api/remote`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '[1]' })).status).toBe(400);
  });

  it('answers on HTTPS for a home-network address and marks the session cookie Secure', async () => {
    const tls = createSelfSigned(['192.168.1.20', '127.0.0.1']);
    const app = createApp({ distDir: 'dist', passphrase: PASS, allowedHosts: ['192.168.1.20'] });
    servers.push(app);
    const secure = createHttpsServer({ key: tls.key, cert: tls.cert }, app.listeners('request')[0] as RequestListener);
    servers.push(secure);
    secure.listen(0, '127.0.0.1');
    await once(secure, 'listening');
    const port = (secure.address() as AddressInfo).port;
    const origin = `https://192.168.1.20:${port}`;
    const call = (path: string, method: string, body?: string, host = `192.168.1.20:${port}`) => new Promise<{ status: number; headers: Record<string, unknown>; text: string }>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, method, ca: tls.cert, servername: undefined, checkServerIdentity: () => undefined, headers: { host, origin, 'content-type': 'application/json' } }, (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, text }));
      });
      req.on('error', reject);
      req.end(body);
    });
    expect((await call('/api/health', 'GET')).status).toBe(200);
    const login = await call('/api/login', 'POST', JSON.stringify({ passphrase: PASS }));
    expect(login.status).toBe(200);
    expect(String(login.headers['set-cookie'])).toContain('Secure');
    expect((await call('/api/health', 'GET', undefined, `192.168.1.99:${port}`)).status).toBe(403);
  });
});
