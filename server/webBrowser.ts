import type { IncomingMessage, ServerResponse } from 'node:http';
import http from 'node:http';
import https from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { sniffImage } from '../src/core/media.ts';

export const MAX_HTML_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 4 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface WebKit {
  send(res: ServerResponse, status: number, body: unknown): void;
  fail(res: ServerResponse, status: number, code: string, message: string): void;
  readAllowed(req: IncomingMessage): boolean;
  originAllowed(req: IncomingMessage): boolean;
  readBody(req: IncomingMessage, max: number): Promise<string | null>;
  isLocalAllowed(req: IncomingMessage): boolean;
  /** Test-only override allowing loopback URLs in automated unit tests with local mock servers. */
  allowLoopback?: boolean;
}

export interface SearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface SearchResult {
  query: string;
  engine: string;
  results: SearchHit[];
}

export interface BrowserImage {
  url: string;
  alt: string;
  width?: number;
  height?: number;
  source: 'og' | 'img' | 'link';
}

export interface BrowserLink {
  ref: string;
  text: string;
  url: string;
}

export interface BrowseResult {
  url: string;
  title: string;
  description: string;
  status: number;
  engine: 'fast' | 'playwright';
  renderedJs: boolean;
  jsFallbackReason?: string;
  headings: string[];
  links: BrowserLink[];
  images: BrowserImage[];
  text: string;
  agentSnapshot: string;
  screenshotBase64?: string;
}

export interface FetchedImage {
  ok: true;
  url: string;
  type: string;
  bytes: number;
  base64: string;
}

function isPrivateIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast/reserved
  return false;
}

/**
 * Checks whether an IPv4 or IPv6 address (including WHATWG-normalized hex IPv4-mapped IPv6 like
 * `::ffff:7f00:1`, NAT64 `64:ff9b::`, ULA, link-local, loopback, and multicast) is private/non-global.
 */
export function isPrivateIp(ip: string): boolean {
  const clean = ip.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!clean || clean === '::1' || clean === '::' || clean === '0.0.0.0') return true;
  if (/^(?:fe[89ab][0-9a-f]:|fc|fd|ff|64:ff9b:|2001:db8:|100::)/.test(clean)) return true;

  // Expanded all-zero loopback such as 0:0:0:0:0:0:0:1 or 0:0:0:0:0:0:0:0
  if (/^(?:0{1,4}:){7}0{0,3}[01]$/.test(clean)) return true;

  // IPv4-mapped IPv6 in dotted form (::ffff:127.0.0.1) or WHATWG hex form (::ffff:7f00:1 / 0:0:0:0:0:ffff:7f00:1)
  const mappedDotted = /^(?:(?:0{1,4}:){5}|::)ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (mappedDotted) return isPrivateIpv4Octets(Number(mappedDotted[1]), Number(mappedDotted[2]));
  const mappedHex = /^(?:(?:0{1,4}:){5}|::)ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(clean);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    const a = (hi >> 8) & 0xff;
    const b = hi & 0xff;
    return isPrivateIpv4Octets(a, b);
  }
  // IPv4-compatible legacy IPv6 (::127.0.0.1 or ::7f00:1)
  const compatHex = /^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(clean);
  if (compatHex) {
    const hi = parseInt(compatHex[1]!, 16);
    return isPrivateIpv4Octets((hi >> 8) & 0xff, hi & 0xff);
  }

  if (isIP(clean) === 4) {
    const parts = clean.split('.').map(Number);
    return isPrivateIpv4Octets(parts[0]!, parts[1]!);
  }
  return false;
}

export interface SafeResolvedUrl {
  url: URL;
  /** Validated IP address pinned for the outbound TCP connection to prevent DNS rebinding (TOCTOU). */
  pinnedAddress?: string;
  pinnedFamily?: 4 | 6;
}

/** Validates an external HTTP(S) URL and resolves + verifies every DNS address against private/loopback/metadata ranges. */
export async function resolveSafeWebUrl(raw: string, allowLoopback = false): Promise<SafeResolvedUrl> {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new Error('Invalid URL.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('Only http:// and https:// URLs are allowed.');
  }
  if (u.username || u.password) {
    throw new Error('URLs with embedded credentials are not allowed.');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!host) throw new Error('Missing URL hostname.');
  if (host.endsWith('.onion') || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('Private or special-use domains are not allowed.');
  }
  if (!allowLoopback) {
    if (host === 'localhost' || host.endsWith('.localhost')) {
      throw new Error('Localhost URLs are blocked by web browser SSRF protection.');
    }
    const ipVer = isIP(host);
    if (ipVer) {
      if (isPrivateIp(host)) throw new Error('Private or loopback IP addresses are blocked.');
      return { url: u, pinnedAddress: host, pinnedFamily: ipVer as 4 | 6 };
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
    const chosen = addrs[0]!;
    return { url: u, pinnedAddress: chosen.address, pinnedFamily: chosen.family === 6 ? 6 : 4 };
  }
  return { url: u };
}

export async function assertSafeWebUrl(raw: string, allowLoopback = false): Promise<URL> {
  return (await resolveSafeWebUrl(raw, allowLoopback)).url;
}

/** Performs one DNS-pinned HTTP(S) GET so the TCP socket connects strictly to the already-validated IP (closes DNS rebinding TOCTOU). */
function pinnedGetOnce(
  resolved: SafeResolvedUrl,
  headers: Record<string, string>,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ status: number; location?: string; contentType: string; bytes: Uint8Array }> {
  return new Promise((resolvePromise, reject) => {
    const u = resolved.url;
    const isHttps = u.protocol === 'https:';
    const mod = isHttps ? https : http;
    const opts: https.RequestOptions = {
      protocol: u.protocol,
      hostname: u.hostname.replace(/^\[|\]$/g, ''),
      port: u.port ? Number(u.port) : (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: 'GET',
      headers,
      signal,
      ...(isHttps ? { servername: u.hostname.replace(/^\[|\]$/g, '') } : {}),
      ...(resolved.pinnedAddress ? {
        lookup: ((_host, lookupOpts, cb) => {
          const family = resolved.pinnedFamily ?? 4;
          if (lookupOpts && typeof lookupOpts === 'object' && lookupOpts.all) {
            (cb as (err: NodeJS.ErrnoException | null, addresses: Array<{ address: string; family: number }>) => void)(null, [{ address: resolved.pinnedAddress!, family }]);
          } else {
            (cb as (err: NodeJS.ErrnoException | null, address: string, family: number) => void)(null, resolved.pinnedAddress!, family);
          }
        }) as https.RequestOptions['lookup'],
      } : {}),
    };
    const req = mod.request(opts, (res) => {
      const status = res.statusCode ?? 0;
      const locHeader = res.headers.location;
      const location = Array.isArray(locHeader) ? locHeader[0] : locHeader;
      const ctHeader = res.headers['content-type'];
      const contentType = Array.isArray(ctHeader) ? (ctHeader[0] ?? '') : (ctHeader ?? '');
      if (status >= 300 && status < 400) {
        res.resume();
        return resolvePromise({ status, location, contentType, bytes: new Uint8Array(0) });
      }
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        res.destroy();
        return reject(new Error(`Response exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`));
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        total += chunk.length;
        if (total > maxBytes) {
          res.destroy();
          reject(new Error(`Response exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolvePromise({ status, contentType, bytes: new Uint8Array(Buffer.concat(chunks)) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

async function fetchSafe(
  rawUrl: string,
  { accept, maxBytes, timeoutMs = 20_000, signal, allowLoopback = false }: {
    accept: string;
    maxBytes: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    allowLoopback?: boolean;
  },
): Promise<{ url: string; status: number; contentType: string; bytes: Uint8Array }> {
  let resolved = await resolveSafeWebUrl(rawUrl, allowLoopback);
  const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
  const headers = {
    'User-Agent': DEFAULT_UA,
    Accept: accept,
    'Accept-Language': 'en-US,en;q=0.9',
    DNT: '1',
  };

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await pinnedGetOnce(resolved, headers, maxBytes, combined);
    if (res.status >= 300 && res.status < 400) {
      if (!res.location) throw new Error(`HTTP ${res.status} redirect without Location header.`);
      resolved = await resolveSafeWebUrl(new URL(res.location, resolved.url.href).href, allowLoopback);
      continue;
    }
    return { url: resolved.url.href, status: res.status, contentType: res.contentType, bytes: res.bytes };
  }
  throw new Error('Too many redirects.');
}

const cleanText = (s: string): string => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/<[^>]+>/g, ' ')
  .replace(/&nbsp;/gi, ' ')
  .replace(/&amp;/gi, '&')
  .replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>')
  .replace(/&quot;/gi, '"')
  .replace(/&#39;|&apos;/gi, "'")
  .replace(/&#(\d+);/g, (_m, n) => String.fromCodePoint(Math.min(0x10ffff, Number(n) || 32)))
  .replace(/\s+/g, ' ')
  .trim();

function attr(tag: string, name: string): string {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
  return m ? cleanText(m[1] ?? m[2] ?? m[3] ?? '') : '';
}

function htmlToMarkdown(html: string): string {
  return html
    .replace(/<(script|style|svg|noscript|iframe|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(h[1-4])[^>]*>([\s\S]*?)<\/\1>/gi, (_m, tag: string, inner: string) => `\n\n${'#'.repeat(Number(tag[1]) || 2)} ${cleanText(inner)}\n`)
    .replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_m, inner: string) => `\n- ${cleanText(inner)}`)
    .replace(/<(p|div|section|article|tr|br|hr)[^>]*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

const JUNK_IMAGE_RE = /(?:favicon|css[-_.]?sprite|spritesheet|icon[-_.]|1x1|pixel|spacer|blank\.gif|loading\.gif|badge|avatar-default|ads?\/|tracker|doubleclick|\.svg(?:\?|$))/i;
const DIRECT_IMAGE_RE = /\.(?:png|jpe?g|webp|gif)(?:\?[^#]*)?(?:#.*)?$/i;

function pickLargestSrcset(srcset: string): string {
  let best = '';
  let bestScore = -1;
  for (const part of srcset.split(',')) {
    const pieces = part.trim().split(/\s+/);
    const url = pieces[0];
    if (!url) continue;
    const desc = pieces[1] ?? '';
    const score = desc.endsWith('w') ? Number(desc.slice(0, -1)) || 0 : desc.endsWith('x') ? (Number(desc.slice(0, -1)) || 1) * 1000 : 1;
    if (score >= bestScore) { bestScore = score; best = url; }
  }
  return best;
}

export function buildFastSnapshot(html: string, pageUrl: string, status = 200, maxChars = 6000): BrowseResult {
  const parsed = new URL(pageUrl);
  const titleM = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = titleM ? cleanText(titleM[1]!) : parsed.hostname;
  const descM = /<meta[^>]+(?:name|property)=["'](?:description|og:description)["'][^>]+content=["']([^"']+)["']/i.exec(html)
    ?? /<meta[^>]+content=["']([^"']+)["'][^>]+(?:name|property)=["'](?:description|og:description)["']/i.exec(html);
  const description = descM ? cleanText(descM[1]!).slice(0, 320) : '';

  const images: BrowserImage[] = [];
  const seenImg = new Set<string>();
  const addImage = (rawSrc: string, alt: string, source: BrowserImage['source'], w?: number, h?: number) => {
    if (!rawSrc || rawSrc.startsWith('data:') || images.length >= 24) return;
    let abs: string;
    try {
      const u = new URL(rawSrc, parsed.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return;
      abs = u.href;
    } catch { return; }
    if (seenImg.has(abs) || JUNK_IMAGE_RE.test(abs)) return;
    if ((w && w < 80) || (h && h < 80)) return;
    seenImg.add(abs);
    images.push({ url: abs, alt: alt.slice(0, 120), ...(w ? { width: w } : {}), ...(h ? { height: h } : {}), source });
  };

  // 1) OpenGraph / Twitter hero images first (usually highest quality cover/art)
  for (const m of html.matchAll(/<meta\b([^>]+)>/gi)) {
    const t = m[1]!;
    const prop = (attr(t, 'property') || attr(t, 'name')).toLowerCase();
    if (prop === 'og:image' || prop === 'twitter:image' || prop === 'og:image:secure_url') {
      addImage(attr(t, 'content'), title, 'og');
    }
  }

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, '');

  // 2) <img> tags (supporting lazy data-src & srcset)
  for (const m of stripped.matchAll(/<img\b([^>]+)>/gi)) {
    const t = m[1]!;
    const srcset = attr(t, 'srcset') || attr(t, 'data-srcset');
    const src = (srcset ? pickLargestSrcset(srcset) : '') || attr(t, 'data-src') || attr(t, 'data-original') || attr(t, 'src');
    const w = Number(attr(t, 'width')) || undefined;
    const h = Number(attr(t, 'height')) || undefined;
    const alt = attr(t, 'alt') || attr(t, 'title') || '';
    addImage(src, alt, 'img', w, h);
  }

  const headings: string[] = [];
  for (const m of stripped.matchAll(/<(h[1-3])[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const t = cleanText(m[2]!);
    if (t && headings.length < 20) headings.push(t.slice(0, 160));
  }

  const links: BrowserLink[] = [];
  const seenLink = new Set<string>();
  for (const m of stripped.matchAll(/<a\b([^>]*href=["']([^"']+)["'][^>]*)>([\s\S]*?)<\/a>/gi)) {
    let abs: string;
    try {
      const u = new URL(m[2]!, parsed.href);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') continue;
      abs = u.href;
    } catch { continue; }
    const label = cleanText(m[3]!) || attr(m[1]!, 'aria-label') || attr(m[1]!, 'title') || '';
    if (DIRECT_IMAGE_RE.test(abs)) addImage(abs, label, 'link');
    if (seenLink.has(abs) || links.length >= 30 || !label) continue;
    seenLink.add(abs);
    links.push({ ref: `@e${links.length + 1}`, text: label.slice(0, 100), url: abs });
  }

  const text = htmlToMarkdown(stripped).slice(0, Math.max(1000, Math.min(maxChars, 14_000)));
  const snapshotLines = [
    `# ${title}`,
    `URL: ${parsed.href}`,
    ...(description ? [`Summary: ${description}`] : []),
    ...(images.length ? ['', `## Images (${images.length})`, ...images.slice(0, 12).map((img, i) => `- [img${i + 1}] ${img.alt || '(unlabeled)'} -> ${img.url}`)] : []),
    ...(links.length ? ['', `## Links (${links.length})`, ...links.slice(0, 15).map((l) => `- ${l.ref} "${l.text}" -> ${l.url}`)] : []),
    '',
    '## Content',
    text,
  ];

  return {
    url: parsed.href,
    title,
    description,
    status,
    engine: 'fast',
    renderedJs: false,
    headings,
    links,
    images,
    text,
    agentSnapshot: snapshotLines.join('\n'),
  };
}

let playwrightQueue: Promise<unknown> = Promise.resolve();
function serializePlaywright<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const run = async () => {
    signal?.throwIfAborted();
    return await fn();
  };
  const next = playwrightQueue.then(run, run);
  playwrightQueue = next.catch(() => undefined);
  return next;
}

async function browseWithPlaywright(
  url: string,
  { maxChars = 6000, signal, allowLoopback = false }: { maxChars?: number; signal?: AbortSignal; allowLoopback?: boolean },
): Promise<BrowseResult> {
  return serializePlaywright(async () => {
    signal?.throwIfAborted();
    const pw = await import('playwright').catch(() => null);
    if (!pw?.chromium) throw new Error('Playwright Chromium is not installed.');
    const browser = await pw.chromium.launch({ headless: true });
    const onAbort = () => { void browser.close().catch(() => undefined); };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      signal?.throwIfAborted();
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        userAgent: DEFAULT_UA,
      });
      const page = await context.newPage();
      // Route EVERY outbound HTTP(S) request through our DNS-pinned SSRF-validated fetchSafe()
      // so Chromium never opens direct sockets or bypasses DNS pinning.
      await page.route('**/*', async (route) => {
        const req = route.request();
        const reqUrl = req.url();
        if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || reqUrl === 'about:blank') return route.continue();
        if (signal?.aborted || req.method() !== 'GET') return route.abort('blockedbyclient');
        try {
          const isImg = req.resourceType() === 'image';
          const fetched = await fetchSafe(reqUrl, {
            accept: isImg ? 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5' : '*/*',
            maxBytes: isImg ? MAX_IMAGE_BYTES : MAX_HTML_BYTES,
            signal,
            allowLoopback,
          });
          await route.fulfill({
            status: fetched.status,
            contentType: fetched.contentType || 'application/octet-stream',
            body: Buffer.from(fetched.bytes),
          });
        } catch {
          await route.abort('blockedbyclient');
        }
      });
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
      signal?.throwIfAborted();
      await page.waitForTimeout(800);
      signal?.throwIfAborted();
      const status = res?.status() ?? 200;
      if (status >= 400) throw new Error(`HTTP ${status}`);
      const finalUrl = page.url() || url;

      // Extract bounded metadata, readable text, links, and images directly inside the page (never copy full DOM HTML).
      const extracted = await page.evaluate((limitChars: number) => {
        const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
        const title = clean(document.title || '');
        const meta = (sel: string) => clean(document.querySelector(sel)?.getAttribute('content') || '');
        const description = meta('meta[name="description"]') || meta('meta[property="og:description"]');
        const ogImage = meta('meta[property="og:image"]') || meta('meta[name="twitter:image"]');
        const bodyText = clean((document.body?.innerText || '').slice(0, limitChars + 500)).slice(0, limitChars);
        const headings = Array.from(document.querySelectorAll('h1,h2,h3'))
          .slice(0, 16)
          .map((h) => clean((h as HTMLElement).innerText || '').slice(0, 140))
          .filter(Boolean);
        const links: Array<{ text: string; url: string }> = [];
        const seenLinks = new Set<string>();
        for (const a of Array.from(document.querySelectorAll('a[href]'))) {
          if (links.length >= 40) break;
          const href = (a as HTMLAnchorElement).href;
          if (!/^https?:\/\//i.test(href) || seenLinks.has(href)) continue;
          const t = clean((a as HTMLAnchorElement).innerText || a.getAttribute('aria-label') || '');
          if (!t) continue;
          seenLinks.add(href);
          links.push({ text: t.slice(0, 120), url: href });
        }
        const imgs: Array<{ url: string; alt: string; width?: number; height?: number; source: 'og' | 'img' }> = [];
        const seenImgs = new Set<string>();
        if (ogImage && /^https?:\/\//i.test(ogImage)) {
          seenImgs.add(ogImage);
          imgs.push({ url: ogImage, alt: title || 'Page preview', source: 'og' });
        }
        for (const img of Array.from(document.images)) {
          if (imgs.length >= 24) break;
          const src = img.currentSrc || img.src;
          if (!/^https?:\/\//i.test(src) || seenImgs.has(src)) continue;
          if (img.complete && img.naturalWidth > 0 && (img.naturalWidth < 100 || img.naturalHeight < 100)) continue;
          seenImgs.add(src);
          imgs.push({
            url: src,
            alt: clean(img.alt || img.title || '').slice(0, 120),
            ...(img.naturalWidth ? { width: img.naturalWidth, height: img.naturalHeight } : {}),
            source: 'img',
          });
        }
        return { title, description, headings, text: bodyText, links, imgs };
      }, maxChars);

      const images = extracted.imgs.filter((i) => !JUNK_IMAGE_RE.test(i.url));
      const links: BrowserLink[] = extracted.links.map((l, i) => ({ ref: `@e${i + 1}`, text: l.text, url: l.url }));
      const shot = await page.screenshot({ type: 'jpeg', quality: 72 }).catch(() => null);
      const agentSnapshot = [
        `URL: ${finalUrl}`,
        extracted.title ? `Title: ${extracted.title.slice(0, 200)}` : '',
        extracted.description ? `Description: ${extracted.description.slice(0, 400)}` : '',
        extracted.headings.length ? `Headings: ${extracted.headings.slice(0, 10).join(' | ')}` : '',
        links.length ? `Links:\n${links.slice(0, 20).map((l) => `  ${l.ref} ${l.text} -> ${l.url}`).join('\n')}` : '',
        images.length ? `Images (${images.length}):\n${images.slice(0, 12).map((i, idx) => `  [img${idx + 1}] ${i.alt || '(no alt)'} -> ${i.url}`).join('\n')}` : '',
        extracted.text ? `Text:\n${extracted.text}` : '',
      ].filter(Boolean).join('\n\n');
      return {
        url: finalUrl,
        title: extracted.title.slice(0, 200),
        description: extracted.description.slice(0, 400),
        status,
        engine: 'playwright',
        renderedJs: true,
        headings: extracted.headings,
        text: extracted.text,
        links,
        images,
        agentSnapshot,
        ...(shot ? { screenshotBase64: shot.toString('base64') } : {}),
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      await browser.close().catch(() => undefined);
    }
  }, signal);
}

export async function browseUrl(
  rawUrl: string,
  { renderJs = false, maxChars = 6000, signal, allowLoopback = false }: {
    renderJs?: boolean;
    maxChars?: number;
    signal?: AbortSignal;
    allowLoopback?: boolean;
  } = {},
): Promise<BrowseResult> {
  signal?.throwIfAborted();
  const safe = await assertSafeWebUrl(rawUrl, allowLoopback);
  if (renderJs) {
    try {
      return await browseWithPlaywright(safe.href, { maxChars, signal, allowLoopback });
    } catch (e) {
      if (signal?.aborted) throw e;
      const fallback = await browseUrl(safe.href, { renderJs: false, maxChars, signal, allowLoopback });
      return { ...fallback, jsFallbackReason: e instanceof Error ? e.message : 'JS browser unavailable; used fast mode.' };
    }
  }
  const fetched = await fetchSafe(safe.href, {
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,text/plain;q=0.8,*/*;q=0.5',
    maxBytes: MAX_HTML_BYTES,
    signal,
    allowLoopback,
  });
  if (/^image\//i.test(fetched.contentType)) {
    return {
      url: fetched.url,
      title: fetched.url.split('/').pop() || 'Image',
      description: `Direct image (${fetched.contentType})`,
      status: fetched.status,
      engine: 'fast',
      renderedJs: false,
      headings: [],
      links: [],
      images: [{ url: fetched.url, alt: 'Direct image', source: 'img' }],
      text: `Direct image URL (${fetched.contentType}, ${fetched.bytes.byteLength} bytes).`,
      agentSnapshot: `# Direct Image\nURL: ${fetched.url}\nType: ${fetched.contentType}`,
    };
  }
  if (fetched.status >= 400) {
    throw new Error(`Remote page returned HTTP ${fetched.status}.`);
  }
  const html = new TextDecoder('utf-8', { fatal: false }).decode(fetched.bytes);
  return buildFastSnapshot(html, fetched.url, fetched.status, maxChars);
}

export async function searchWeb(
  query: string,
  { maxResults = 6, signal, allowLoopback = false }: { maxResults?: number; signal?: AbortSignal; allowLoopback?: boolean } = {},
): Promise<SearchResult> {
  const q = query.trim();
  if (!q) throw new Error('Provide a non-empty search query.');
  const limit = Math.max(1, Math.min(Math.trunc(maxResults) || 6, 12));

  // Primary: DuckDuckGo zero-history HTML endpoint (no API key required)
  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
    const fetched = await fetchSafe(ddgUrl, {
      accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
      maxBytes: 2 * 1024 * 1024,
      timeoutMs: 15_000,
      signal,
      allowLoopback,
    });
    if (fetched.status === 200) {
      const html = new TextDecoder().decode(fetched.bytes);
      const hits: SearchHit[] = [];
      const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>)?/gi;
      for (const m of html.matchAll(re)) {
        if (hits.length >= limit) break;
        let href = m[1]!;
        try {
          const parsed = new URL(href, 'https://duckduckgo.com');
          const uddg = parsed.searchParams.get('uddg');
          href = uddg ? decodeURIComponent(uddg) : parsed.href;
        } catch { continue; }
        if (!/^https?:\/\//i.test(href)) continue;
        hits.push({ title: cleanText(m[2]!), url: href, snippet: cleanText(m[3] || m[4] || '').slice(0, 280) });
      }
      if (hits.length) return { query: q, engine: 'duckduckgo', results: hits };
    }
  } catch { /* fall through to Bing RSS */ }

  // Fallback: Bing RSS (no API key, no CAPTCHA)
  const bingUrl = `https://www.bing.com/search?format=rss&q=${encodeURIComponent(q)}`;
  const fetched = await fetchSafe(bingUrl, {
    accept: 'application/rss+xml,application/xml,text/xml;q=0.9,*/*;q=0.5',
    maxBytes: 2 * 1024 * 1024,
    timeoutMs: 15_000,
    signal,
    allowLoopback,
  });
  const xml = new TextDecoder().decode(fetched.bytes);
  const hits: SearchHit[] = [];
  for (const m of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
    if (hits.length >= limit) break;
    const block = m[1]!;
    const title = cleanText(/<title>([\s\S]*?)<\/title>/i.exec(block)?.[1] || '');
    const link = cleanText(/<link>([\s\S]*?)<\/link>/i.exec(block)?.[1] || '');
    const snippet = cleanText(/<description>([\s\S]*?)<\/description>/i.exec(block)?.[1] || '').slice(0, 280);
    if (title && /^https?:\/\//i.test(link)) hits.push({ title, url: link, snippet });
  }
  return { query: q, engine: 'bing-rss', results: hits };
}

export async function fetchWebImage(
  rawUrl: string,
  { signal, allowLoopback = false }: { signal?: AbortSignal; allowLoopback?: boolean } = {},
): Promise<FetchedImage> {
  const fetched = await fetchSafe(rawUrl, {
    accept: 'image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5',
    maxBytes: MAX_IMAGE_BYTES,
    timeoutMs: 20_000,
    signal,
    allowLoopback,
  });
  if (fetched.status < 200 || fetched.status >= 300) {
    throw new Error(`Image host returned HTTP ${fetched.status}.`);
  }
  const sniff = sniffImage(fetched.bytes);
  if (!sniff.ok) throw new Error(sniff.reason);
  return {
    ok: true,
    url: fetched.url,
    type: sniff.type,
    bytes: fetched.bytes.byteLength,
    base64: Buffer.from(fetched.bytes).toString('base64'),
  };
}

/** Handles `/api/web/search`, `/api/web/browse`, `/api/web/fetch-image`, and same-origin CSP-safe `GET /api/web/image-preview`. */
export async function webBrowserRoute(req: IncomingMessage, res: ServerResponse, path: string, kit: WebKit): Promise<void> {
  if (!kit.isLocalAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Set a passphrase to use the web browser from another device.');
  const allowLoopback = kit.allowLoopback === true;

  if (path === '/api/web/image-preview' && req.method === 'GET') {
    if (!kit.readAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin read is not allowed.');
    const q = (req.url ?? '').split('?')[1] ?? '';
    const target = new URLSearchParams(q).get('url')?.trim() ?? '';
    if (!target) return kit.fail(res, 400, 'bad_request', 'Missing url parameter.');
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    try {
      const fetched = await fetchSafe(target, {
        accept: 'image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5',
        maxBytes: MAX_PREVIEW_BYTES,
        timeoutMs: 15_000,
        signal: ac.signal,
        allowLoopback,
      });
      if (fetched.status < 200 || fetched.status >= 300) return kit.fail(res, 502, 'web_error', `Image host returned HTTP ${fetched.status}.`);
      const sniff = sniffImage(fetched.bytes);
      if (!sniff.ok) return kit.fail(res, 415, 'invalid_image', sniff.reason);
      res.writeHead(200, {
        'content-type': sniff.type,
        'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
        'content-disposition': 'inline',
      });
      res.end(Buffer.from(fetched.bytes));
    } catch (e) {
      kit.fail(res, 400, 'web_error', e instanceof Error ? e.message : 'Could not load preview image.');
    }
    return;
  }

  if (req.method !== 'POST') return kit.fail(res, 405, 'bad_request', 'Use POST.');
  if (!kit.originAllowed(req)) return kit.fail(res, 403, 'forbidden', 'Cross-origin requests are not allowed.');
  const ct = (req.headers['content-type'] ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') return kit.fail(res, 415, 'unsupported_media_type', 'Content-Type must be application/json.');
  const raw = await kit.readBody(req, 64 * 1024);
  if (raw === null) return kit.fail(res, 413, 'payload_too_large', 'Request body is too large.');
  let body: Record<string, unknown>;
  try {
    const p: unknown = JSON.parse(raw);
    if (!p || typeof p !== 'object' || Array.isArray(p)) throw new Error('shape');
    body = p as Record<string, unknown>;
  } catch {
    return kit.fail(res, 400, 'bad_request', 'Body must be valid JSON.');
  }
  const ac = new AbortController();
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });

  if (path === '/api/web/search') {
    const queries = Array.isArray(body.queries)
      ? body.queries.filter((q): q is string => typeof q === 'string' && !!q.trim()).slice(0, 4)
      : typeof body.query === 'string' && body.query.trim() ? [body.query.trim()] : [];
    if (!queries.length) return kit.fail(res, 400, 'bad_request', 'Provide query or queries.');
    const maxResults = typeof body.maxResults === 'number' ? body.maxResults : 6;
    const settled = await Promise.all(queries.map(async (q) => {
      try {
        return { ok: true as const, ...(await searchWeb(q, { maxResults, signal: ac.signal, allowLoopback })) };
      } catch (e) {
        return { ok: false as const, query: q, error: e instanceof Error ? e.message : 'Search failed.' };
      }
    }));
    if (queries.length === 1 && !Array.isArray(body.queries)) {
      const one = settled[0]!;
      return one.ok ? kit.send(res, 200, one) : kit.fail(res, 502, 'web_error', one.error);
    }
    return kit.send(res, 200, { ok: true, results: settled });
  }

  if (path === '/api/web/browse') {
    const urls = Array.isArray(body.urls)
      ? body.urls.filter((u): u is string => typeof u === 'string' && !!u.trim()).slice(0, 4)
      : typeof body.url === 'string' && body.url.trim() ? [body.url.trim()] : [];
    if (!urls.length) return kit.fail(res, 400, 'bad_request', 'Provide url or urls.');
    const renderJs = body.renderJs === true;
    const maxChars = typeof body.maxChars === 'number' ? body.maxChars : 6000;
    const settled = await Promise.all(urls.map(async (u) => {
      try {
        return { ok: true as const, ...(await browseUrl(u, { renderJs, maxChars, signal: ac.signal, allowLoopback })) };
      } catch (e) {
        return { ok: false as const, url: u, error: e instanceof Error ? e.message : 'Could not open URL.' };
      }
    }));
    if (urls.length === 1 && !Array.isArray(body.urls)) {
      const one = settled[0]!;
      return one.ok ? kit.send(res, 200, one) : kit.fail(res, 400, 'web_error', one.error);
    }
    return kit.send(res, 200, { ok: true, pages: settled });
  }

  if (path === '/api/web/fetch-image') {
    const urls = Array.isArray(body.urls)
      ? body.urls.filter((u): u is string => typeof u === 'string' && !!u.trim()).slice(0, 8)
      : typeof body.url === 'string' && body.url.trim() ? [body.url.trim()] : [];
    if (!urls.length) return kit.fail(res, 400, 'bad_request', 'Provide url or urls.');
    const settled = await Promise.all(urls.map(async (u) => {
      try {
        return await fetchWebImage(u, { signal: ac.signal, allowLoopback });
      } catch (e) {
        return { ok: false as const, url: u, error: e instanceof Error ? e.message : 'Could not download image.' };
      }
    }));
    if (urls.length === 1 && !Array.isArray(body.urls)) {
      const one = settled[0]!;
      return one.ok ? kit.send(res, 200, one) : kit.fail(res, 400, 'web_error', one.error);
    }
    return kit.send(res, 200, { ok: true, images: settled });
  }

  return kit.fail(res, 404, 'not_found', 'Unknown web route.');
}
