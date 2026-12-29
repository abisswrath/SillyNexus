// Guided remote access: HTTPS on the home network with a self-signed certificate, and Tailscale Serve.
// Settings are stored in .env.local and take effect after a restart (automatic with the launcher).
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { isLoopback, MIN_PASSPHRASE } from './auth.ts';
import { PRIVATE_DIR, PRIVATE_FILE } from './fsStore.ts';
import { certCovers, createSelfSigned } from './selfsigned.ts';
import { pickServePort, serveOnTailnet, tailscaleInfo, unserveOnTailnet } from './tailscale.ts';
import type { Runner, ServePort, TailscaleInfo } from './tailscale.ts';

export const DEFAULT_LAN_PORT = 5443;
const VIRTUAL_ADAPTER = /vethernet|wsl|hyper-v|virtualbox|vmware|vmnet|docker|^br-|^veth|virbr|zerotier|tailscale|wireguard|radmin|hamachi|^utun|^tun|^tap/i;

/** Private IPv4 addresses of this computer (home networks), excluding loopback, link-local and Tailscale. */
export function lanAddresses(ifaces = networkInterfaces()): string[] {
  const real = new Set<string>();
  const virtual = new Set<string>();
  for (const [name, list] of Object.entries(ifaces)) {
    // Virtual adapters (WSL, Hyper-V, Docker, VMs, VPNs) have private addresses a phone cannot reach.
    const out = VIRTUAL_ADAPTER.test(name) ? virtual : real;
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const [x, y] = a.address.split('.').map(Number) as [number, number];
      const priv = x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168);
      if (priv) out.add(a.address);
    }
  }
  return real.size ? [...real] : [...virtual];
}

function atomicWriteSync(file: string, content: string): void {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, content, { encoding: 'utf8', mode: PRIVATE_FILE });
    renameSync(tmp, file);
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

/** Loads the home-network certificate from `dir`, or makes a new one when the addresses changed, key/cert mismatch, or it expires soon. */
export function ensureLanCert(dir: string, names: readonly string[]): { key: string; cert: string } {
  const keyFile = join(dir, 'lan-key.pem');
  const certFile = join(dir, 'lan-cert.pem');
  if (existsSync(keyFile) && existsSync(certFile)) {
    try {
      const cert = readFileSync(certFile, 'utf8');
      const key = readFileSync(keyFile, 'utf8');
      if (certCovers(cert, names, new Date(), key)) return { key, cert };
    } catch { /* regenerate */ }
  }
  const made = createSelfSigned(names);
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR });
  atomicWriteSync(keyFile, made.key);
  atomicWriteSync(certFile, made.cert);
  return { key: made.key, cert: made.cert };
}

export interface RemoteSettings {
  /** HTTPS listener for the home network, or null when off. */
  lanPort: number | null;
  /** host or host:port allowed for Tailscale Serve, or null when off. */
  tailscaleHost: string | null;
}

export interface RemoteStatus {
  launcher: boolean;
  passphraseSet: boolean;
  /** True when passwordless remote access (`SILLYNEXUS_NO_AUTH=on`) is active. */
  noAuth: boolean;
  appPort: number;
  bindHost: string;
  /** Hosts listed by hand in SILLYNEXUS_ALLOWED_HOSTS. */
  manualHosts: string[];
  lan: { enabled: boolean; port: number; addresses: string[]; urls: string[]; fingerprint: string | null; addressChanged: boolean };
  tailscale: TailscaleInfo & { enabled: boolean; url: string | null };
  /** SILLYNEXUS_* values set in the real environment, which .env.local cannot change. */
  envOverrides: string[];
  pendingRestart: boolean;
}

export interface ApplyRequest {
  lan?: boolean;
  lanPort?: number;
  tailscale?: boolean;
  passphrase?: string;
  /** Explicitly opt in to passwordless hosting (e.g. trusted private Tailscale/LAN) or remove an existing server passphrase. */
  noAuth?: boolean;
  /** Clear any saved server passphrase so the app opens without a login screen. */
  clearPassphrase?: boolean;
}
export type ApplyResult =
  | { ok: true; restarting: boolean; tailscaleUrl: string | null }
  | { ok: false; status: number; code: string; message: string; enableUrl?: string };

export interface RemoteDeps {
  appPort: number;
  bindHost: string;
  manualHosts: string[];
  running: RemoteSettings;
  passphraseSet: boolean;
  noAuth?: boolean;
  launcher: boolean;
  /** Addresses the running HTTPS listener's certificate covers. */
  lanCertAddresses: string[];
  lanFingerprint: string | null;
  /** Optional live check confirming the LAN HTTPS listener actually bound (false after EADDRINUSE). */
  lanActive?: () => boolean;
  tailscale: Runner | null;
  persist: (name: string, value: string | undefined) => Promise<void>;
  /** Optional multi-key atomic transaction (preferred over sequential persist calls). */
  persistMany?: (entries: ReadonlyArray<readonly [string, string | undefined]>) => Promise<void>;
  envOverrides: string[];
  restart: () => void;
  addresses?: () => string[];
}

const tsUrl = (host: string | null) => (host ? `https://${host}` : null);

export function createRemoteControl(d: RemoteDeps) {
  let pendingRestart = false;
  let applyChain: Promise<unknown> = Promise.resolve();
  const addresses = d.addresses ?? (() => lanAddresses());

  async function status(): Promise<RemoteStatus> {
    const now = addresses();
    const lanPort = d.running.lanPort ?? DEFAULT_LAN_PORT;
    const lanOn = d.running.lanPort !== null && (d.lanActive ? d.lanActive() : true);
    const ts = await tailscaleInfo(d.tailscale, d.appPort);
    const servedHost = ts.dnsName && ts.servedOn ? (ts.servedOn === 443 ? ts.dnsName : `${ts.dnsName}:${ts.servedOn}`) : null;
    const allowed = !!servedHost && (d.running.tailscaleHost === servedHost || d.manualHosts.includes(servedHost));
    return {
      launcher: d.launcher,
      passphraseSet: d.passphraseSet,
      noAuth: d.noAuth === true,
      appPort: d.appPort,
      bindHost: d.bindHost,
      manualHosts: d.manualHosts,
      lan: {
        enabled: lanOn,
        port: lanPort,
        addresses: now,
        urls: lanOn ? now.map((a) => `https://${a}:${lanPort}`) : [],
        fingerprint: lanOn ? d.lanFingerprint : null,
        addressChanged: lanOn && now.some((a) => !d.lanCertAddresses.includes(a)),
      },
      tailscale: { ...ts, enabled: allowed, url: allowed ? tsUrl(servedHost) : null },
      envOverrides: d.envOverrides,
      pendingRestart,
    };
  }

  async function applyInner(req: ApplyRequest): Promise<ApplyResult> {
    const bad = (message: string): ApplyResult => ({ ok: false, status: 400, code: 'bad_request', message });
    const lan = req.lan ?? d.running.lanPort !== null;
    const lanPort = req.lanPort ?? d.running.lanPort ?? DEFAULT_LAN_PORT;
    if (!Number.isInteger(lanPort) || lanPort < 1024 || lanPort > 65535 || lanPort === d.appPort) return bad('Choose a home-network port between 1024 and 65535, different from the app’s own port.');
    // .env.local values are read trimmed, so the saved passphrase is too. Reject newlines before touching Tailscale.
    const passphrase = req.passphrase?.trim() || undefined;
    const clearPass = req.clearPassphrase === true;
    if (passphrase !== undefined && /[\r\n]/.test(passphrase)) return bad('The access passphrase must be a single line.');
    if (passphrase !== undefined && (passphrase.length < MIN_PASSPHRASE || passphrase.length > 1024)) return bad(`The access passphrase needs at least ${MIN_PASSPHRASE} characters.`);
    const wantsTs = req.tailscale ?? d.running.tailscaleHost !== null;
    const exposed = lan || wantsTs || !isLoopback(d.bindHost) || d.manualHosts.length > 0;
    const willHavePass = clearPass ? false : (passphrase !== undefined || d.passphraseSet);
    const wantsNoAuth = req.noAuth === true ? true : req.noAuth === false ? false : (d.noAuth === true && passphrase === undefined);
    if (exposed && !willHavePass && !wantsNoAuth) return bad('Choose an access passphrase first (or explicitly allow passwordless access on your private network).');
    const clearNoAuthOnPass = willHavePass && (d.noAuth === true || req.noAuth !== undefined);
    const writes = [
      'SILLYNEXUS_LAN',
      'SILLYNEXUS_LAN_PORT',
      'SILLYNEXUS_TAILSCALE_HOST',
      ...(passphrase !== undefined || clearPass ? ['SILLYNEXUS_PASSPHRASE'] : []),
      ...(req.noAuth !== undefined || clearPass || clearNoAuthOnPass ? ['SILLYNEXUS_NO_AUTH'] : []),
    ];
    const locked = d.envOverrides.filter((n) => writes.includes(n));
    if (locked.length) return bad(`These settings come from the system environment, not .env.local, so they cannot be changed here: ${locked.join(', ')}.`);

    let tailscaleHost: string | null = d.running.tailscaleHost;
    if (req.tailscale === true) {
      const info = await tailscaleInfo(d.tailscale, d.appPort);
      if (!info.installed) return bad('Tailscale is not installed on this computer.');
      if (info.state !== 'Running' || !info.dnsName) return bad('Tailscale is not connected. Open Tailscale on this computer and sign in, then try again.');
      if (!info.https) return { ok: false, status: 400, code: 'bad_request', message: 'Turn on HTTPS certificates for your tailnet first (Tailscale admin console → DNS → HTTPS Certificates), then try again.', enableUrl: 'https://login.tailscale.com/admin/dns' };
      const port = pickServePort(info);
      if (port === null) return bad('Tailscale Serve ports 443, 8443 and 10000 already publish other things on this computer.');
      if (info.servedOn === null) {
        const r = await serveOnTailnet(d.tailscale!, d.appPort, port);
        if (!r.ok) return { ok: false, status: 502, code: 'tailscale_failed', message: r.message, enableUrl: r.enableUrl };
      }
      tailscaleHost = port === 443 ? info.dnsName : `${info.dnsName}:${port}`;
    } else if (req.tailscale === false) {
      const info = await tailscaleInfo(d.tailscale, d.appPort);
      if (info.servedOn !== null && d.tailscale) {
        const stopped = await unserveOnTailnet(d.tailscale, info.servedOn as ServePort);
        if (!stopped) return { ok: false, status: 502, code: 'tailscale_failed', message: 'Could not stop Tailscale Serve cleanly. Check Tailscale on this computer and try again.' };
      }
      tailscaleHost = null;
    }

    const batch: Array<readonly [string, string | undefined]> = [];
    if (clearPass) batch.push(['SILLYNEXUS_PASSPHRASE', undefined]);
    else if (passphrase !== undefined) batch.push(['SILLYNEXUS_PASSPHRASE', passphrase]);
    if (req.noAuth !== undefined || clearPass || clearNoAuthOnPass) {
      const saveNoAuth = !willHavePass && wantsNoAuth && exposed;
      batch.push(['SILLYNEXUS_NO_AUTH', saveNoAuth ? 'on' : undefined]);
    }
    batch.push(['SILLYNEXUS_LAN', lan ? 'on' : undefined]);
    batch.push(['SILLYNEXUS_LAN_PORT', lan && lanPort !== DEFAULT_LAN_PORT ? String(lanPort) : undefined]);
    batch.push(['SILLYNEXUS_TAILSCALE_HOST', tailscaleHost ?? undefined]);
    if (d.persistMany) await d.persistMany(batch);
    else for (const [name, value] of batch) await d.persist(name, value);
    pendingRestart = true;
    if (d.launcher) setTimeout(d.restart, 400);
    return { ok: true, restarting: d.launcher, tailscaleUrl: tsUrl(tailscaleHost) };
  }

  function apply(req: ApplyRequest): Promise<ApplyResult> {
    const next = applyChain.then(() => applyInner(req), () => applyInner(req));
    applyChain = next.catch(() => undefined);
    return next;
  }

  return { status, apply };
}
export type RemoteControl = ReturnType<typeof createRemoteControl>;
