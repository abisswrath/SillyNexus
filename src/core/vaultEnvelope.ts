// SN-008V: vault envelope schema, strict hostile-input parsing, canonical base64 and media packing.
// Pure and synchronous; no cryptography happens here.
import { sniffImage } from './media.ts';

export const VAULT_FORMAT = 'sillynexus.vault';
export const VAULT_VERSION = 1;
/** Current write format (SN-015). Version 1 stays readable forever. */
export const VAULT_VERSION_2 = 2;
export const BUNDLE_FORMAT = 'sillynexus.vault-bundle';
export const MAX_ENVELOPE_BYTES = 50 * 1024 * 1024;
/** A v2 envelope holds only the story text and the media index; matches the 50 MiB server story ceiling. */
export const MAX_ENVELOPE_V2_BYTES = 50 * 1024 * 1024;
/** Sanity limits per story (v2): the real ceiling is the server's configured storage. */
export const MAX_MEDIA_COUNT_V2 = 2048;
export const MAX_MEDIA_TOTAL_BYTES_V2 = 1024 * 1024 * 1024;
/** Story-part plaintext allowance for the media index ({id:{type,size}} per image). */
export const MAX_STORY_INDEX_BYTES = 512 * 1024;
export const MEDIA_MAGIC = 'SNM1';
/** Magic + IV + tag around an image of at most MAX_MEDIA_ITEM_BYTES. */
export const MEDIA_BLOB_OVERHEAD = 4 + 12 + 16;
/** Exported bundle file cap (a single JSON string must stay below V8's string limit). */
export const MAX_BUNDLE_BYTES = 256 * 1024 * 1024;
export const MAX_MEDIA_TOTAL_BYTES = 32 * 1024 * 1024;
export const MAX_MEDIA_ITEM_BYTES = 8 * 1024 * 1024;
export const MAX_MEDIA_COUNT = 1024;
export const MAX_MEDIA_HEADER_BYTES = 256 * 1024;
/** Encrypted story wrapper ({mediaRev,text}) cap for legacy v1; keeps a 32 MiB media part inside the 50 MiB envelope. */
export const MAX_STORY_PLAIN_BYTES = 4 * 1024 * 1024;
/** Encrypted story wrapper ({text,media}) cap for v2 (images live in separate blobs); 36 MiB plaintext fits inside the 50 MiB envelope (~48.7 MiB base64). */
export const MAX_STORY_PLAIN_BYTES_V2 = 36 * 1024 * 1024;
export const TAG_BYTES = 16;
export const IV_BYTES = 12;
export const SALT_BYTES = 16;
export const KEY_BYTES = 32;
export const KDF_CREATE = { m: 19456, t: 2, p: 1 } as const;
export const KDF_LIMITS = { mMin: 19456, mMax: 65536, tMin: 2, tMax: 6, pMin: 1, pMax: 4 } as const;

export type VaultErrorCode =
  | 'invalid-envelope' | 'unsupported' | 'too-large' | 'wrong-password' | 'wrong-recovery-key'
  | 'corrupt' | 'no-such-wrap' | 'weak-password' | 'insecure-context' | 'invalid-media' | 'invalid-input';

/** Safe, user-presentable error. Messages never contain supplied secrets or plaintext. */
export class VaultError extends Error {
  readonly code: VaultErrorCode;
  constructor(code: VaultErrorCode, message: string) {
    super(message);
    this.name = 'VaultError';
    this.code = code;
  }
}

export interface VaultMeta { id: string; title: string; createdAt: number; updatedAt: number }
export interface Sealed { iv: string; ct: string }
export interface PasswordKdf { alg: 'argon2id'; m: number; t: number; p: number; salt: string }
export interface KeyWrap { kind: 'password' | 'recovery'; kdf: PasswordKdf | { alg: 'raw' }; key: Sealed }
export interface VaultEnvelopeV1 {
  format: 'sillynexus.vault';
  version: 1;
  story: VaultMeta;
  wraps: KeyWrap[];
  parts: { story: Sealed; media: Sealed & { rev: string } };
}
/** Images live in separate immutable encrypted blobs; `media` lists their ids in plaintext. */
export interface VaultEnvelopeV2 {
  format: 'sillynexus.vault';
  version: 2;
  story: VaultMeta;
  wraps: KeyWrap[];
  parts: { story: Sealed };
  media: string[];
  /** The story knows playthroughs. A version that does not refuses this file, instead of saving it back without them. */
  playthroughs?: true;
}
export type VaultEnvelope = VaultEnvelopeV1 | VaultEnvelopeV2;
export interface VaultBundle {
  format: 'sillynexus.vault-bundle';
  version: 2;
  envelope: VaultEnvelopeV2;
  /** Raw encrypted blobs keyed by media id. */
  media: Map<string, Uint8Array>;
}
export interface VaultMediaItem { id: string; type: string; bytes: Uint8Array }

export type ParseResult = { ok: true; envelope: VaultEnvelope } | { ok: false; code: VaultErrorCode; message: string };

// ---------- base64 (standard alphabet, padded, canonical only) ----------
export function b64encode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
// Linear scans only: a whole-string regex overflows V8's backtracking stack on multi-megabyte media parts.
const NON_B64 = /[^A-Za-z0-9+/]/;
const B64_VALUES = (() => {
  const t = new Int8Array(128).fill(-1);
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  for (let i = 0; i < abc.length; i++) t[abc.charCodeAt(i)] = i;
  return t;
})();
const b64val = (s: string, i: number): number => { const c = s.charCodeAt(i); return c < 128 ? (B64_VALUES[c] as number) : -1; };
const nativeFromBase64 = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
/** Canonical-form check without decoding; returns the decoded byte length, or null when the input is not canonical. */
export function b64length(s: string): number | null {
  if (typeof s !== 'string' || s.length % 4 !== 0) return null;
  const n = s.length;
  if (n === 0) return 0;
  const pad = s.charCodeAt(n - 1) === 61 ? (s.charCodeAt(n - 2) === 61 ? 2 : 1) : 0;
  if (NON_B64.test(pad ? s.slice(0, n - pad) : s)) return null;
  // the bits after the last full byte must be zero (one encoding per value)
  if (pad === 2 && (b64val(s, n - 3) & 15) !== 0) return null;
  if (pad === 1 && (b64val(s, n - 2) & 3) !== 0) return null;
  return (n / 4) * 3 - pad;
}
/** Returns null for non-canonical input (bad alphabet, missing padding, nonzero trailing bits, whitespace). */
export function b64decode(s: string): Uint8Array | null {
  const len = b64length(s);
  if (len === null) return null;
  if (nativeFromBase64) return nativeFromBase64(s);
  const out = new Uint8Array(len);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const v = (b64val(s, i) << 18) | (b64val(s, i + 1) << 12) | ((b64val(s, i + 2) & 63) << 6) | (b64val(s, i + 3) & 63);
    out[o++] = v >>> 16;
    if (o < len) out[o++] = (v >>> 8) & 255;
    if (o < len) out[o++] = v & 255;
  }
  return out;
}

// ---------- validation ----------
const fail = (code: VaultErrorCode, message: string): never => { throw new VaultError(code, message); };
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
function exact(v: unknown, keys: string[], what: string): Record<string, unknown> {
  if (!isObj(v)) return fail('invalid-envelope', `Invalid vault: ${what} must be an object.`);
  const own = Object.keys(v);
  if (own.length !== keys.length || !keys.every((k) => Object.prototype.hasOwnProperty.call(v, k))) {
    return fail('invalid-envelope', `Invalid vault: unexpected or missing fields in ${what}.`);
  }
  return v;
}
const ID_RE = /^[\w-]{1,64}$/;
const HEX32_RE = /^[0-9a-f]{32}$/;
/** Version 2 image ids: 128 random bits, assigned whenever an image enters a v2 story and never derived from its content. */
export const MEDIA_ID_RE = /^[0-9a-f]{32}$/;
/** Ids older stores and v1 envelopes may carry (legacy ids are SHA-256 of the image); only ever read, never written to v2. */
export const LEGACY_MEDIA_ID_RE = /^[0-9a-f]{16,64}$/;
const isTime = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const b64Len = (bytes: number) => Math.ceil(bytes / 3) * 4;

export function validateMeta(m: unknown, what = 'story'): VaultMeta {
  const o = exact(m, ['id', 'title', 'createdAt', 'updatedAt'], what);
  if (typeof o.id !== 'string' || !ID_RE.test(o.id)) fail('invalid-envelope', 'Invalid vault: malformed story id.');
  if (typeof o.title !== 'string' || o.title.length > 200) fail('invalid-envelope', 'Invalid vault: malformed title.');
  if (!isTime(o.createdAt) || !isTime(o.updatedAt)) fail('invalid-envelope', 'Invalid vault: malformed timestamp.');
  return { id: o.id as string, title: o.title as string, createdAt: o.createdAt as number, updatedAt: o.updatedAt as number };
}

function sealed(v: unknown, what: string, minCt: number, maxCt: number, extra?: string): Sealed & { rev?: string } {
  const o = exact(v, extra ? ['iv', 'ct', extra] : ['iv', 'ct'], what);
  const { iv, ct } = o;
  if (typeof iv !== 'string' || iv.length !== b64Len(IV_BYTES) || b64length(iv) !== IV_BYTES) {
    fail('invalid-envelope', `Invalid vault: malformed ${what} IV.`);
  }
  if (typeof ct !== 'string' || ct.length > b64Len(maxCt)) fail('too-large', `Invalid vault: ${what} is too large.`);
  const len = b64length(ct as string);
  if (len === null || len < minCt || len > maxCt) fail('invalid-envelope', `Invalid vault: malformed ${what} ciphertext.`);
  const out: Sealed & { rev?: string } = { iv: iv as string, ct: ct as string };
  if (extra) {
    if (typeof o[extra] !== 'string' || !HEX32_RE.test(o[extra] as string)) fail('invalid-envelope', 'Invalid vault: malformed media revision.');
    out.rev = o[extra] as string;
  }
  return out;
}

function kdfOf(v: unknown): PasswordKdf | { alg: 'raw' } {
  if (isObj(v) && v.alg === 'raw') { exact(v, ['alg'], 'kdf'); return { alg: 'raw' }; }
  if (isObj(v) && v.alg !== 'argon2id') return fail('unsupported', 'Unsupported vault key-derivation algorithm.');
  const o = exact(v, ['alg', 'm', 't', 'p', 'salt'], 'kdf');
  const L = KDF_LIMITS;
  const num = (x: unknown, lo: number, hi: number) => typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;
  if (!num(o.m, L.mMin, L.mMax) || !num(o.t, L.tMin, L.tMax) || !num(o.p, L.pMin, L.pMax)) {
    return fail('unsupported', 'Vault key-derivation parameters are outside the supported range.');
  }
  if (typeof o.salt !== 'string' || o.salt.length !== b64Len(SALT_BYTES) || b64length(o.salt) !== SALT_BYTES) {
    return fail('invalid-envelope', 'Invalid vault: malformed salt.');
  }
  return { alg: 'argon2id', m: o.m as number, t: o.t as number, p: o.p as number, salt: o.salt };
}

function parseWraps(value: unknown): KeyWrap[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) fail('invalid-envelope', 'Invalid vault: wrong number of key wraps.');
  const wraps: KeyWrap[] = (value as unknown[]).map((w) => {
    const wo = exact(w, ['kind', 'kdf', 'key'], 'wrap');
    if (wo.kind !== 'password' && wo.kind !== 'recovery') return fail('unsupported', 'Unsupported key-wrap kind.');
    const kdf = kdfOf(wo.kdf);
    if ((wo.kind === 'password') !== (kdf.alg === 'argon2id')) return fail('invalid-envelope', 'Invalid vault: key wrap and KDF disagree.');
    const key = sealed(wo.key, 'wrapped key', KEY_BYTES + TAG_BYTES, KEY_BYTES + TAG_BYTES);
    return { kind: wo.kind, kdf, key };
  });
  const kinds = wraps.map((w) => w.kind);
  if (kinds.filter((k) => k === 'password').length !== 1 || kinds.filter((k) => k === 'recovery').length > 1) {
    fail('invalid-envelope', 'Invalid vault: expected one password wrap and at most one recovery wrap.');
  }
  return wraps;
}

/** Validates an untrusted value and returns a freshly built, normalized envelope (throws VaultError). */
export function assertEnvelope(value: unknown): VaultEnvelope {
  if (!isObj(value)) return fail('invalid-envelope', 'Invalid vault: envelope must be an object.');
  if (value.format !== VAULT_FORMAT) fail('invalid-envelope', 'This is not a SillyNexus vault.');
  if (value.version === VAULT_VERSION_2) return assertEnvelopeV2(value);
  if (value.version !== VAULT_VERSION) {
    exact(value, ['format', 'version', 'story', 'wraps', 'parts'], 'envelope');
    return fail('unsupported', 'Unsupported vault version.');
  }
  const o = exact(value, ['format', 'version', 'story', 'wraps', 'parts'], 'envelope');
  const story = validateMeta(o.story);
  const wraps = parseWraps(o.wraps);
  const p = exact(o.parts, ['story', 'media'], 'parts');
  const storyPart = sealed(p.story, 'story', TAG_BYTES, MAX_STORY_PLAIN_BYTES + TAG_BYTES);
  const mediaPart = sealed(p.media, 'media', TAG_BYTES + 4 + 2, 4 + MAX_MEDIA_HEADER_BYTES + MAX_MEDIA_TOTAL_BYTES + TAG_BYTES, 'rev');
  return {
    format: VAULT_FORMAT, version: VAULT_VERSION, story, wraps,
    parts: { story: storyPart, media: { iv: mediaPart.iv, ct: mediaPart.ct, rev: mediaPart.rev as string } },
  };
}

function assertEnvelopeV2(value: Record<string, unknown>): VaultEnvelopeV2 {
  const runs = value.playthroughs === true;
  const o = exact(value, ['format', 'version', 'story', 'wraps', 'parts', 'media', ...(runs ? ['playthroughs'] : [])], 'envelope');
  const story = validateMeta(o.story);
  const wraps = parseWraps(o.wraps);
  const p = exact(o.parts, ['story'], 'parts');
  const storyPart = sealed(p.story, 'story', TAG_BYTES, MAX_STORY_PLAIN_BYTES_V2 + MAX_STORY_INDEX_BYTES + TAG_BYTES);
  if (!Array.isArray(o.media) || o.media.length > MAX_MEDIA_COUNT_V2) fail('invalid-envelope', 'Invalid vault: malformed media list.');
  const seen = new Set<string>();
  for (const id of o.media as unknown[]) {
    if (typeof id !== 'string' || !MEDIA_ID_RE.test(id) || seen.has(id)) fail('invalid-envelope', 'Invalid vault: malformed or duplicated media id.');
    seen.add(id as string);
  }
  return { format: VAULT_FORMAT, version: VAULT_VERSION_2, story, wraps, parts: { story: storyPart }, media: [...seen], ...(runs ? { playthroughs: true } : {}) };
}

/** Exact UTF-8 byte length without allocating a full Uint8Array copy (avoids 50–100 MB peak spikes on parse/save). */
function utf8Length(s: string): number {
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function serializeEnvelope(envelope: VaultEnvelope): string {
  const checked = assertEnvelope(envelope);
  const text = JSON.stringify(checked);
  const cap = checked.version === VAULT_VERSION_2 ? MAX_ENVELOPE_V2_BYTES : MAX_ENVELOPE_BYTES;
  if (utf8Length(text) > cap) throw new VaultError('too-large', 'This story is too large to store in one vault.');
  return text;
}

export function parseEnvelope(text: string): ParseResult {
  try {
    if (typeof text !== 'string' || text.length > MAX_ENVELOPE_BYTES) throw new VaultError('too-large', 'Vault file is too large.');
    const byteLen = utf8Length(text);
    if (byteLen > MAX_ENVELOPE_BYTES) throw new VaultError('too-large', 'Vault file is too large.');
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new VaultError('invalid-envelope', 'Vault file is not valid JSON.'); }
    const envelope = assertEnvelope(parsed);
    if (envelope.version === VAULT_VERSION_2 && byteLen > MAX_ENVELOPE_V2_BYTES) throw new VaultError('too-large', 'Vault file is too large.');
    return { ok: true, envelope };
  } catch (e) {
    if (e instanceof VaultError) return { ok: false, code: e.code, message: e.message };
    return { ok: false, code: 'invalid-envelope', message: 'Vault file could not be read.' };
  }
}

/** Cheap routing hint only (never validation): does the text look like a vault envelope or bundle? */
export function isEnvelopeText(text: string): boolean {
  if (typeof text !== 'string' || !/^\s*\{/.test(text)) return false;
  const head = text.slice(0, 4096);
  return head.includes(`"${VAULT_FORMAT}"`) || head.includes(`"${BUNDLE_FORMAT}"`);
}

// ---------- media blobs and export bundles ----------
/** Shape check of an encrypted media blob: "SNM1" | 12-byte IV | ciphertext with tag. Cryptographic validity is checked on open. */
export function isMediaBlob(bytes: Uint8Array): boolean {
  if (!(bytes instanceof Uint8Array)) return false;
  if (bytes.length < MEDIA_BLOB_OVERHEAD + 1 || bytes.length > MEDIA_BLOB_OVERHEAD + MAX_MEDIA_ITEM_BYTES) return false;
  for (let i = 0; i < 4; i++) if (bytes[i] !== MEDIA_MAGIC.charCodeAt(i)) return false;
  return true;
}

export function serializeBundle(envelope: VaultEnvelopeV2, blobs: Map<string, Uint8Array>): string {
  const checked = assertEnvelope(envelope);
  if (checked.version !== VAULT_VERSION_2) throw new VaultError('invalid-envelope', 'Only version 2 vaults can be bundled.');
  const parts: string[] = [];
  for (const id of checked.media) {
    const blob = blobs.get(id);
    if (!blob || !isMediaBlob(blob)) throw new VaultError('invalid-media', 'An image is missing from this device, so the story cannot be exported yet.');
    parts.push(`${JSON.stringify(id)}:"${b64encode(blob)}"`);
  }
  const text = `{"format":"${BUNDLE_FORMAT}","version":2,"envelope":${JSON.stringify(checked)},"media":{${parts.join(',')}}}`;
  if (text.length > MAX_BUNDLE_BYTES) throw new VaultError('too-large', 'This story is too large to export as one file.');
  return text;
}

/**
 * Extra B: Builds a v2 export bundle as chunked Blob parts instead of concatenating a single massive JS string,
 * avoiding V8 string length limits and >1 GB RAM spikes on large media-heavy stories.
 */
export function serializeBundleBlob(envelope: VaultEnvelopeV2, blobs: Map<string, Uint8Array>): Blob {
  const checked = assertEnvelope(envelope);
  if (checked.version !== VAULT_VERSION_2) throw new VaultError('invalid-envelope', 'Only version 2 vaults can be bundled.');
  const parts: BlobPart[] = [
    `{"format":"${BUNDLE_FORMAT}","version":2,"envelope":${JSON.stringify(checked)},"media":{`,
  ];
  let first = true;
  for (const id of checked.media) {
    const blob = blobs.get(id);
    if (!blob || !isMediaBlob(blob)) throw new VaultError('invalid-media', 'An image is missing from this device, so the story cannot be exported yet.');
    parts.push(`${first ? '' : ','}${JSON.stringify(id)}:"`, b64encode(blob), '"');
    first = false;
  }
  parts.push('}}');
  return new Blob(parts, { type: 'application/json' });
}

export type BundleResult = { ok: true; bundle: VaultBundle } | { ok: false; code: VaultErrorCode; message: string };

export function parseBundle(text: string): BundleResult {
  try {
    if (typeof text !== 'string' || text.length > MAX_BUNDLE_BYTES) throw new VaultError('too-large', 'Vault file is too large.');
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { throw new VaultError('invalid-envelope', 'Vault file is not valid JSON.'); }
    const o = exact(parsed, ['format', 'version', 'envelope', 'media'], 'bundle');
    if (o.format !== BUNDLE_FORMAT) throw new VaultError('invalid-envelope', 'This is not a SillyNexus vault.');
    if (o.version !== VAULT_VERSION_2) throw new VaultError('unsupported', 'Unsupported vault version.');
    const envelope = assertEnvelope(o.envelope);
    if (envelope.version !== VAULT_VERSION_2) throw new VaultError('invalid-envelope', 'Invalid vault bundle.');
    if (!isObj(o.media)) throw new VaultError('invalid-envelope', 'Invalid vault bundle.');
    const entries = Object.entries(o.media);
    if (entries.length !== envelope.media.length) throw new VaultError('invalid-envelope', 'Vault bundle images do not match its index.');
    const listed = new Set(envelope.media);
    const media = new Map<string, Uint8Array>();
    for (const [id, b64] of entries) {
      if (!listed.has(id) || typeof b64 !== 'string') throw new VaultError('invalid-envelope', 'Vault bundle images do not match its index.');
      const bytes = b64decode(b64);
      if (!bytes || !isMediaBlob(bytes)) throw new VaultError('invalid-envelope', 'Vault bundle contains a malformed image.');
      media.set(id, bytes);
    }
    return { ok: true, bundle: { format: BUNDLE_FORMAT, version: 2, envelope, media } };
  } catch (e) {
    if (e instanceof VaultError) return { ok: false, code: e.code, message: e.message };
    return { ok: false, code: 'invalid-envelope', message: 'Vault file could not be read.' };
  }
}

// ---------- media packing ----------
export function checkItem(it: VaultMediaItem): string {
  if (!it || typeof it.id !== 'string' || !LEGACY_MEDIA_ID_RE.test(it.id)) throw new VaultError('invalid-media', 'Invalid media identifier.');
  if (!(it.bytes instanceof Uint8Array)) throw new VaultError('invalid-media', 'Invalid media bytes.');
  if (it.bytes.length > MAX_MEDIA_ITEM_BYTES) throw new VaultError('invalid-media', 'Images must be 8 MB or smaller.');
  const s = sniffImage(it.bytes);
  if (!s.ok) throw new VaultError('invalid-media', s.reason);
  if (s.type !== it.type) throw new VaultError('invalid-media', 'Image type does not match its content.');
  return s.type;
}

/** Layout: u32be header length | UTF-8 JSON [{id,type,size}] | concatenated raw bytes. */
export function packMedia(items: VaultMediaItem[]): Uint8Array {
  if (!Array.isArray(items) || items.length > MAX_MEDIA_COUNT) throw new VaultError('invalid-media', 'Too many images.');
  const seen = new Set<string>();
  let total = 0;
  for (const it of items) {
    checkItem(it);
    if (seen.has(it.id)) throw new VaultError('invalid-media', 'Duplicate media identifier.');
    seen.add(it.id);
    total += it.bytes.length;
    if (total > MAX_MEDIA_TOTAL_BYTES) throw new VaultError('invalid-media', 'Images exceed the 32 MB per-story limit.');
  }
  const header = new TextEncoder().encode(JSON.stringify(items.map((i) => ({ id: i.id, type: i.type, size: i.bytes.length }))));
  if (header.length > MAX_MEDIA_HEADER_BYTES) throw new VaultError('invalid-media', 'Media index is too large.');
  const out = new Uint8Array(4 + header.length + total);
  new DataView(out.buffer).setUint32(0, header.length, false);
  out.set(header, 4);
  let at = 4 + header.length;
  for (const it of items) { out.set(it.bytes, at); at += it.bytes.length; }
  return out;
}

/** Strict inverse of packMedia. Returned items own copies of the bytes (input may be wiped afterwards). */
export function unpackMedia(packed: Uint8Array): VaultMediaItem[] {
  const bad = (m: string): never => fail('invalid-media', m);
  if (packed.length < 4) bad('Media part is truncated.');
  const hlen = new DataView(packed.buffer, packed.byteOffset, packed.byteLength).getUint32(0, false);
  if (hlen > MAX_MEDIA_HEADER_BYTES || 4 + hlen > packed.length) bad('Media header is invalid.');
  let hdr: unknown;
  try { hdr = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(packed.subarray(4, 4 + hlen))); } catch { bad('Media header is invalid.'); }
  if (!Array.isArray(hdr) || hdr.length > MAX_MEDIA_COUNT) bad('Media header is invalid.');
  const seen = new Set<string>();
  const items: VaultMediaItem[] = [];
  let at = 4 + hlen;
  for (const h of hdr as unknown[]) {
    const o = exact(h, ['id', 'type', 'size'], 'media entry');
    if (typeof o.id !== 'string' || !LEGACY_MEDIA_ID_RE.test(o.id) || seen.has(o.id)) bad('Media identifiers are invalid or duplicated.');
    if (typeof o.type !== 'string' || typeof o.size !== 'number' || !Number.isInteger(o.size) || o.size < 1 || o.size > MAX_MEDIA_ITEM_BYTES) bad('Media entry is invalid.');
    if (at + (o.size as number) > packed.length) bad('Media part is truncated.');
    seen.add(o.id as string);
    const bytes = packed.slice(at, at + (o.size as number));
    at += o.size as number;
    const s = sniffImage(bytes);
    if (!s.ok || s.type !== o.type) bad('Image type does not match its content.');
    items.push({ id: o.id as string, type: o.type as string, bytes });
  }
  if (at !== packed.length) bad('Media part has unexpected extra data.');
  if (at - 4 - hlen > MAX_MEDIA_TOTAL_BYTES) bad('Media exceeds the size limit.');
  return items;
}
