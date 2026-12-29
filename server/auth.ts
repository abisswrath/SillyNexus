import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { unlink } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { atomicWriteFile } from './fsStore.ts';

export const SESSION_COOKIE = 'sn_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MIN_PASSPHRASE = 12;

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

export function isLoopback(host: string): boolean {
  return LOOPBACK.has(host.trim().toLowerCase()) || /^127\.\d+\.\d+\.\d+$/.test(host.trim());
}

/** Headers that a reverse proxy on this computer (tailscale serve, cloudflared, nginx…) adds to the requests it forwards. */
const PROXY_HEADERS = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'via', 'cf-connecting-ip', 'tailscale-user-login', 'tailscale-user-name'];

/**
 * True only for a request made on this computer itself. A proxy such as `tailscale serve` connects from
 * 127.0.0.1 too, so a loopback socket alone does not prove the user is at this machine; the forwarding
 * headers the proxy adds mark the request as remote.
 */
export function isDirectLocal(req: IncomingMessage): boolean {
  if (!isLoopback((req.socket.remoteAddress ?? '').replace(/^::ffff:/, ''))) return false;
  return !PROXY_HEADERS.some((h) => req.headers[h] !== undefined);
}

const HOST_ENTRY = /^(?:\[[0-9a-f:.]+\]|[a-z0-9.-]{1,253})(?::\d{1,5})?$/;

/** Parses SILLYNEXUS_ALLOWED_HOSTS ("host[:port], ..."). Throws on an invalid entry. */
export function parseAllowedHosts(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const h = part.trim().toLowerCase();
    if (!h) continue;
    if (!HOST_ENTRY.test(h) || h.includes('*')) throw new Error(`Invalid SILLYNEXUS_ALLOWED_HOSTS entry: "${part.trim()}"`);
    out.push(h);
  }
  return out;
}

/** An entry without a port matches the bare host (proxy on 80/443) and host:<listening port>. */
export function hostMatches(host: string | undefined, localPort: number | undefined, extra: readonly string[], secure = false): boolean {
  if (!host) return false;
  const h = host.toLowerCase();
  if (h === `127.0.0.1:${localPort}` || h === `localhost:${localPort}` || h === `[::1]:${localPort}`) return true;
  if ((!secure && localPort === 80) || (secure && localPort === 443)) {
    if (h === '127.0.0.1' || h === 'localhost' || h === '[::1]') return true;
  }
  for (const e of extra) {
    if (h === e) return true;
    if (!/:\d+$/.test(e) && h === `${e}:${localPort}`) return true;
  }
  return false;
}

export function fetchSiteOk(req: IncomingMessage): boolean {
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none';
}

/** Same-origin check for state-changing calls: the Origin must be a host this server answers to. */
export function originMatches(req: IncomingMessage, extra: readonly string[]): boolean {
  const o = req.headers.origin;
  if (!o || !fetchSiteOk(req)) return false;
  const port = req.socket.localPort;
  const tls = Boolean((req.socket as { encrypted?: boolean }).encrypted);
  const scheme = tls ? 'https' : 'http';
  if (o === `${scheme}://127.0.0.1:${port}` || o === `${scheme}://localhost:${port}` || o === `${scheme}://[::1]:${port}`) return true;
  if ((!tls && port === 80) || (tls && port === 443)) {
    if (o === `${scheme}://127.0.0.1` || o === `${scheme}://localhost` || o === `${scheme}://[::1]`) return true;
  }
  if (!extra.length) return false;
  let u: URL;
  try {
    u = new URL(o);
  } catch {
    return false;
  }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.origin !== o) return false;
  return extra.some((e) => u.host === e || (!/:\d+$/.test(e) && u.host === `${e}:${port}`));
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

export interface ServerConfig {
  host: string;
  port: number;
  allowedHosts: string[];
  passphrase?: string;
  /** Explicit user opt-in (`SILLYNEXUS_NO_AUTH=on`) allowing remote access on private networks (e.g. Tailscale/LAN) without a server passphrase. */
  noAuth: boolean;
  dataDir: string;
  remote: boolean;
  /** HTTPS listener port for the home network (SILLYNEXUS_LAN=on), or null. */
  lanPort: number | null;
  /** Tailscale Serve host (SILLYNEXUS_TAILSCALE_HOST), also allowed as a Host, or null. */
  tailscaleHost: string | null;
}

/** Resolves SILLYNEXUS_* settings. `get` reads a name from the environment (or .env.local). Throws on unsafe config. */
export function resolveConfig(get: (name: string) => string | undefined): ServerConfig {
  const host = get('SILLYNEXUS_HOST')?.trim() || '127.0.0.1';
  const port = Number(get('PORT') ?? 5173);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be a number between 0 and 65535.');
  const allowedHosts = parseAllowedHosts(get('SILLYNEXUS_ALLOWED_HOSTS'));
  const passphrase = get('SILLYNEXUS_PASSPHRASE') || undefined;
  const noAuth = /^(on|1|true|yes)$/i.test(get('SILLYNEXUS_NO_AUTH')?.trim() ?? '');
  const dataDir = get('SILLYNEXUS_DATA_DIR')?.trim() || 'data';
  const lanOn = /^(on|1|true|yes)$/i.test(get('SILLYNEXUS_LAN')?.trim() ?? '');
  const lanPort = lanOn ? Number(get('SILLYNEXUS_LAN_PORT') ?? 5443) : null;
  if (lanPort !== null && (!Number.isInteger(lanPort) || lanPort < 1 || lanPort > 65535 || lanPort === port)) throw new Error('SILLYNEXUS_LAN_PORT must be a free port number, different from PORT.');
  const tailscaleHost = parseAllowedHosts(get('SILLYNEXUS_TAILSCALE_HOST'))[0] ?? null;
  if (tailscaleHost && !allowedHosts.includes(tailscaleHost)) allowedHosts.push(tailscaleHost);
  const remote = !isLoopback(host) || allowedHosts.length > 0 || lanPort !== null;
  if (remote && !passphrase && !noAuth) {
    throw new Error('Remote access (home network, Tailscale, SILLYNEXUS_HOST not loopback or SILLYNEXUS_ALLOWED_HOSTS set) requires SILLYNEXUS_PASSPHRASE (or set SILLYNEXUS_NO_AUTH=on for trusted private networks).');
  }
  if (passphrase !== undefined && passphrase.length < MIN_PASSPHRASE) {
    throw new Error(`SILLYNEXUS_PASSPHRASE must be at least ${MIN_PASSPHRASE} characters.`);
  }
  return { host, port, allowedHosts, passphrase, noAuth, dataDir, remote, lanPort, tailscaleHost };
}

export function checkPassphrase(given: string, expected: string): boolean {
  return timingSafeEqual(digest(given), digest(expected));
}

/**
 * Who is signed in. With `saved` it outlasts a restart. The file holds a hash of each token, keyed with the passphrase:
 * nobody can sign in with what is in it, and a new passphrase ends every session.
 */
export class SessionStore {
  private readonly sessions = new Map<string, number>();
  private readonly passphrase: string;
  private readonly ttl: number;
  private readonly max: number;
  private file: string | null;
  private writing: Promise<void> = Promise.resolve();

  constructor(saved: { file: string; passphrase: string } | null = null, now = Date.now(), ttl = SESSION_TTL_MS, max = 1000) {
    this.file = saved?.file ?? null;
    this.passphrase = saved?.passphrase ?? '';
    this.ttl = ttl;
    this.max = max;
    if (!this.file) return;
    try {
      for (const [hash, exp] of Object.entries(JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>)) {
        if (typeof exp === 'number' && exp > now) this.sessions.set(hash, Math.min(exp, now + ttl));
      }
    } catch { /* none yet, or damaged: everybody signs in again */ }
  }

  private hash(token: string): string {
    return createHmac('sha256', this.passphrase).update(token).digest('base64url');
  }

  private save(): Promise<void> {
    this.writing = this.writing
      .then(() => (this.file ? atomicWriteFile(this.file, JSON.stringify(Object.fromEntries(this.sessions))) : undefined))
      .catch((e: unknown) => console.error(`Could not save who is signed in, so every device has to sign in again after a restart: ${String(e)}`));
    return this.writing;
  }

  async create(now = Date.now()): Promise<string> {
    this.prune(now);
    if (this.sessions.size >= this.max) {
      const oldest = this.sessions.keys().next().value;
      if (oldest !== undefined) this.sessions.delete(oldest);
    }
    const token = randomBytes(32).toString('base64url');
    this.sessions.set(this.hash(token), now + this.ttl);
    await this.save();
    return token;
  }

  /** Sliding expiry: using a session extends it, which is noted once a day. */
  verify(token: string | undefined, now = Date.now()): boolean {
    if (!token) return false;
    const hash = this.hash(token), exp = this.sessions.get(hash);
    if (exp === undefined) return false;
    if (exp <= now) {
      this.sessions.delete(hash);
      return false;
    }
    if (now + this.ttl - exp >= this.ttl / 30) {
      this.sessions.delete(hash);
      this.sessions.set(hash, now + this.ttl);
      void this.save();
    }
    return true;
  }

  async delete(token: string | undefined): Promise<void> {
    if (token && this.sessions.delete(this.hash(token))) await this.save();
  }

  /** A new passphrase was saved. It counts from the next start on: until then this server goes on, and then everybody signs in again. */
  async forgetSaved(): Promise<void> {
    const file = this.file;
    this.file = null;
    await this.writing;
    if (file) await unlink(file).catch(() => undefined);
  }

  private prune(now: number): void {
    for (const [t, exp] of this.sessions) if (exp <= now) this.sessions.delete(t);
  }
}
/** Counts failed logins per client address in a fixed window. */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; start: number }>();
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit = 5, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  blocked(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    if (!h) return false;
    if (now - h.start >= this.windowMs) {
      this.hits.delete(key);
      return false;
    }
    return h.count >= this.limit;
  }

  fail(key: string, now = Date.now()): void {
    const h = this.hits.get(key);
    if (!h || now - h.start >= this.windowMs) {
      if (this.hits.size >= 10_000) {
        for (const [k, v] of this.hits) {
          if (now - v.start >= this.windowMs) this.hits.delete(k);
        }
        // Evict only the oldest non-blocked entry (or oldest entry overall) instead of wiping active lockouts.
        if (this.hits.size >= 10_000) {
          let victim: string | undefined;
          for (const [k, v] of this.hits) {
            if (v.count < this.limit) { victim = k; break; }
          }
          victim ??= this.hits.keys().next().value;
          if (victim !== undefined) this.hits.delete(victim);
        }
      }
      this.hits.set(key, { count: 1, start: now });
    } else h.count++;
  }

  reset(key: string): void {
    this.hits.delete(key);
  }
}

export function readCookie(req: IncomingMessage, name: string): string | undefined {
  const raw = req.headers.cookie;
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim() || undefined;
  }
  return undefined;
}

export function isSecureRequest(req: IncomingMessage): boolean {
  if ((req.socket as { encrypted?: boolean }).encrypted) return true;
  // X-Forwarded-Proto is only trusted from a proxy on this machine (tailscale serve, cloudflared).
  const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  if (peer !== '127.0.0.1' && peer !== '::1') return false;
  const xf = req.headers['x-forwarded-proto'];
  const v = Array.isArray(xf) ? xf[0] : xf;
  return (v ?? '').split(',')[0]?.trim().toLowerCase() === 'https';
}

export function sessionCookie(req: IncomingMessage, token: string, maxAgeMs = SESSION_TTL_MS): string {
  const parts = [`${SESSION_COOKIE}=${token}`, 'HttpOnly', 'SameSite=Strict', 'Path=/', `Max-Age=${Math.floor(maxAgeMs / 1000)}`];
  if (isSecureRequest(req)) parts.push('Secure');
  return parts.join('; ');
}

export function clearedCookie(req: IncomingMessage): string {
  return sessionCookie(req, '', 0);
}
