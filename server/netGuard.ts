/**
 * Unified SSRF, private-IP CIDR classifier, and fail-closed DNS-pinning guard shared across
 * `/api/web/*`, `/api/generate`, `/api/models`, `/api/generate-image`, and HTTP MCP servers.
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';

/** Why another device cannot use a model server on this computer or its network yet, and what to do about it. */
export const PRIVATE_ENDPOINT = 'This address belongs to the computer that runs SillyNexus, or to its network. Use it there once: open SillyNexus at localhost on that computer and test the connection or play a turn. After that it also works on your other devices.';

export interface ValidatedAddress {
  address: string;
  family: 4 | 6;
}

/** Normalizes a hostname/IP literal: trims, lowercases, strips `[...]` and trailing FQDN dots. */
export function normalizeHost(raw: string): string {
  return raw.trim().replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
}

export function isPrivateIpv4Octets(a: number, b: number, c = 0, d = 0): boolean {
  if (!Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(c) || !Number.isInteger(d)) return true;
  if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) return true;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT / Tailscale
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 RFC1918
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 IETF, 192.0.2.0/24 TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a >= 224) return true; // multicast (224/4), reserved (240/4), broadcast
  return false;
}

/** Parses any canonical or compressed IPv6 literal (including dotted IPv4 tails like `::ffff:127.0.0.1`) into 8 16-bit hextets. */
function parseIpv6Hextets(addr: string): number[] | null {
  const zoneIdx = addr.indexOf('%');
  const clean = (zoneIdx >= 0 ? addr.slice(0, zoneIdx) : addr).toLowerCase();
  if (!clean) return null;
  // Convert trailing dotted IPv4 into 2 hextets when present.
  let expanded = clean;
  const lastColon = clean.lastIndexOf(':');
  if (lastColon >= 0 && clean.slice(lastColon + 1).includes('.')) {
    const v4 = clean.slice(lastColon + 1);
    if (isIP(v4) !== 4) return null;
    const o = v4.split('.').map(Number);
    const hi = ((o[0]! << 8) | o[1]!).toString(16);
    const lo = ((o[2]! << 8) | o[3]!).toString(16);
    expanded = `${clean.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = expanded.split('::');
  if (halves.length > 2) return null;
  const parsePart = (s: string): number[] | null => {
    if (!s) return [];
    const parts = s.split(':');
    const out: number[] = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };
  const left = parsePart(halves[0]!);
  if (!left) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const right = parsePart(halves[1]!);
  if (!right) return null;
  const missing = 8 - left.length - right.length;
  if (missing < 1) return null;
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Checks whether an IPv4 or IPv6 literal is private, loopback, link-local, documentation, or non-global.
 * Returns `false` for non-IP DNS hostnames (never misclassifying public domains like `ffmpeg.org` or `fdroid.org`).
 */
export function isPrivateIp(ip: string): boolean {
  const clean = normalizeHost(ip);
  const zoneFree = clean.includes('%') ? clean.slice(0, clean.indexOf('%')) : clean;
  const ver = isIP(zoneFree);
  if (ver === 0) return false;
  if (ver === 4) {
    const o = zoneFree.split('.').map(Number);
    return isPrivateIpv4Octets(o[0]!, o[1]!, o[2]!, o[3]!);
  }
  const h = parseIpv6Hextets(clean);
  if (!h) return true; // Fail closed on unparseable IPv6
  const allZero0to5 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
  // :: (unspecified), ::1 (loopback), ::/96 IPv4-compatible (e.g. ::127.0.0.1 / ::7f00:1)
  if (allZero0to5) {
    if (h[6] === 0 && (h[7] === 0 || h[7] === 1)) return true;
    const a = (h[6]! >> 8) & 0xff, b = h[6]! & 0xff, c = (h[7]! >> 8) & 0xff, d = h[7]! & 0xff;
    return isPrivateIpv4Octets(a, b, c, d);
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
    return isPrivateIpv4Octets((h[6]! >> 8) & 0xff, h[6]! & 0xff, (h[7]! >> 8) & 0xff, h[7]! & 0xff);
  }
  // ::ffff:0:0:0/96 SIIT IPv4-translated
  if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) return true;
  // 64:ff9b::/96 (well-known NAT64) and 64:ff9b:1::/48 (local-use NAT64)
  if (h[0] === 0x0064 && h[1] === 0xff9b && ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 1)) return true;
  // 100::/64 discard prefix
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true;
  // 2001:db8::/32 documentation, 2001::/32 Teredo, 2001:2::/48 benchmarking, 2001:10::/28 ORCHID
  if (h[0] === 0x2001 && (h[1] === 0x0db8 || h[1] === 0x0000 || (h[1] === 0x0002 && h[2] === 0) || (h[1]! & 0xfff0) === 0x0010 || (h[1]! & 0xfff0) === 0x0020)) return true;
  // 2002::/16 6to4 (embeds IPv4 in h[1], h[2] — block private embedded IPv4 or all 6to4)
  if (h[0] === 0x2002) return true;
  // fc00::/7 Unique Local Address (fc00..fdff)
  if ((h[0]! & 0xfe00) === 0xfc00) return true;
  // fe80::/10 Link-Local (fe80..febf) and fec0::/10 deprecated Site-Local
  if ((h[0]! & 0xffc0) === 0xfe80 || (h[0]! & 0xffc0) === 0xfec0) return true;
  // ff00::/8 Multicast
  if ((h[0]! & 0xff00) === 0xff00) return true;
  return false;
}

/** True for loopback, private IP literals, and special-use local/onion domains (never false-positives on public DNS names). */
export function isPrivateOrSpecialHost(hostname: string): boolean {
  const h = normalizeHost(hostname);
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.onion')) {
    return true;
  }
  return isPrivateIp(h);
}

/**
 * Resolves a hostname and verifies EVERY returned address is globally routable (fail-closed on DNS error or empty).
 * Returns all validated addresses so pinned sockets retain IPv4/IPv6 Happy Eyeballs fallback.
 */
export async function resolvePublicAddresses(rawHost: string): Promise<ValidatedAddress[]> {
  const host = normalizeHost(rawHost);
  if (!host || isPrivateOrSpecialHost(host)) {
    throw new Error(`Host "${host || rawHost}" is a private or local address.`);
  }
  const ipVer = isIP(host);
  if (ipVer === 4 || ipVer === 6) {
    return [{ address: host, family: ipVer }];
  }
  let addrs: Array<{ address: string; family: number }>;
  try {
    addrs = await lookup(host, { all: true });
  } catch {
    throw new Error(`Could not resolve host "${host}".`);
  }
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) {
    throw new Error(`Host "${host}" resolves to a private or loopback IP address.`);
  }
  return addrs.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }));
}

/** Builds a Node `net`/`http`/`https` custom `lookup` pinned strictly to the pre-validated IP set. */
export function createPinnedLookup(addresses: readonly ValidatedAddress[]): LookupFunction {
  return ((_host: string, options: unknown, callback: unknown) => {
    const cb = (typeof options === 'function' ? options : callback) as (
      err: NodeJS.ErrnoException | null,
      address: string | ValidatedAddress[],
      family?: number,
    ) => void;
    const opts = typeof options === 'object' && options !== null ? (options as { all?: boolean; family?: number }) : {};
    const wanted = opts.family === 4 || opts.family === 6 ? addresses.filter((a) => a.family === opts.family) : addresses;
    const list = wanted.length ? wanted : addresses;
    if (!list.length) {
      cb(Object.assign(new Error('No validated addresses available.'), { code: 'ENOTFOUND' }), '');
      return;
    }
    if (opts.all) {
      cb(null, list.map((a) => ({ address: a.address, family: a.family })));
    } else {
      const chosen = list[0]!;
      cb(null, chosen.address, chosen.family);
    }
  }) as LookupFunction;
}

const FORBIDDEN_MCP_HEADERS = new Set([
  'host', 'origin', 'cookie', 'referer', 'forwarded', 'via',
  'proxy-authorization', 'upgrade', 'te', 'keep-alive',
  'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip',
  'cf-connecting-ip', 'tailscale-user-login', 'tailscale-user-name',
  'content-length', 'transfer-encoding', 'connection',
]);
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

export function sanitizeMcpHeaders(headers: Record<string, string> | undefined, hasBearer = false): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) {
    const name = k.trim();
    const low = name.toLowerCase();
    if (!name || !HEADER_NAME_RE.test(name) || FORBIDDEN_MCP_HEADERS.has(low) || low.startsWith('x-forwarded-')) continue;
    if (typeof v !== 'string' || /[\r\n\0]/.test(v)) continue;
    if (hasBearer && low === 'authorization') continue;
    out[name] = v;
  }
  return out;
}
