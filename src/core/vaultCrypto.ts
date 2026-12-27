// SN-008V: per-story authenticated encryption. Argon2id (hash-wasm) -> AES-256-GCM key wrap of a random data key;
// native WebCrypto AES-GCM for the story and media parts. Pure: no storage, logging, or global state.
// Note: JS cannot guarantee memory zeroization; owned transient byte buffers are overwritten best-effort only.
import {
  IV_BYTES, KDF_CREATE, KDF_LIMITS, KEY_BYTES, SALT_BYTES, MAX_STORY_PLAIN_BYTES, MAX_STORY_PLAIN_BYTES_V2, MAX_STORY_INDEX_BYTES, VAULT_FORMAT, VAULT_VERSION, VAULT_VERSION_2,
  MAX_MEDIA_COUNT_V2, MAX_MEDIA_ITEM_BYTES, MAX_MEDIA_TOTAL_BYTES_V2, MEDIA_BLOB_OVERHEAD, MEDIA_ID_RE, MEDIA_MAGIC,
  VaultError, assertEnvelope, b64decode, b64encode, checkItem, packMedia, serializeEnvelope, unpackMedia, validateMeta,
} from './vaultEnvelope.ts';
import type { KeyWrap, PasswordKdf, Sealed, VaultEnvelope, VaultEnvelopeV1, VaultEnvelopeV2, VaultMediaItem, VaultMeta } from './vaultEnvelope.ts';
import { sniffImage } from './media.ts';

export { VaultError } from './vaultEnvelope.ts';
export type { VaultEnvelope, VaultEnvelopeV1, VaultEnvelopeV2, VaultMediaItem, VaultMeta } from './vaultEnvelope.ts';

/** Per-image facts kept inside the encrypted story part (v2). */
export interface MediaMeta { type: string; size: number }
export type MediaIndex = Map<string, MediaMeta>;

export interface CreateResult {
  envelope: VaultEnvelopeV2; key: CryptoKey; recoveryKey?: string; blobs: Map<string, Uint8Array>;
  /** The sealed story text: the input with every image reference rewritten to the image's new random id. */
  storyText: string;
  /** Input image id -> the fresh id it was sealed under. */
  ids: Map<string, string>;
}
/** `media` is filled only for version 1 envelopes; for version 2 use `index` and openMediaBlob. */
export interface UnlockResult { key: CryptoKey; story: VaultMeta; storyText: string; media: VaultMediaItem[]; index: MediaIndex; version: 1 | 2 }
export type SecretKind = 'password' | 'recovery';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });
const PASSWORD_MIN = 12;
const PASSWORD_MAX = 1024;

function subtle(): SubtleCrypto {
  const c = globalThis.crypto;
  if (!c?.subtle || globalThis.isSecureContext === false) {
    throw new VaultError('insecure-context', 'Encryption needs a secure context. Open SillyNexus via https:// or http://localhost.');
  }
  return c.subtle;
}
function rand(n: number): Uint8Array {
  subtle();
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
}
const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const wipe = (...bufs: Uint8Array[]) => { for (const b of bufs) b.fill(0); };

// ---------- canonical AAD (JSON arrays of primitives in fixed order) ----------
type Version = 1 | 2;
const base = (version: Version, part: string, id: string): unknown[] => [VAULT_FORMAT, version, part, id];
const aadStoryV1 = (m: VaultMeta, rev: string) => JSON.stringify([...base(1, 'story', m.id), m.title, m.createdAt, m.updatedAt, rev]);
const aadMediaV1 = (id: string, rev: string) => JSON.stringify([...base(1, 'media', id), rev]);
const aadStoryV2 = (m: VaultMeta) => JSON.stringify([...base(2, 'story', m.id), m.title, m.createdAt, m.updatedAt]);
/** Binds the blob to its story, its id and its declared type: blobs cannot be swapped between stories, ids or types. */
const aadBlob = (storyId: string, mediaId: string, type: string) => JSON.stringify([...base(2, 'media', storyId), mediaId, type]);
// Wraps are unchanged between envelope versions (AAD binds wrap-format 1), so converting v1 to v2 keeps every wrap,
// including a recovery wrap whose secret is not available at conversion time.
const aadWrap = (id: string, w: Pick<KeyWrap, 'kind' | 'kdf'>) =>
  JSON.stringify([...base(1, 'wrap', id), w.kind, w.kdf.alg === 'argon2id' ? ['argon2id', w.kdf.m, w.kdf.t, w.kdf.p, w.kdf.salt] : ['raw']]);

async function seal(key: CryptoKey, plain: Uint8Array, aad: string): Promise<Sealed> {
  const iv = rand(IV_BYTES);
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: enc.encode(aad), tagLength: 128 }, key, plain as BufferSource);
  return { iv: b64encode(iv), ct: b64encode(new Uint8Array(ct)) };
}
/** Returns null on authentication failure. */
async function open(key: CryptoKey, s: Sealed, aad: string): Promise<Uint8Array | null> {
  const iv = b64decode(s.iv), ct = b64decode(s.ct);
  if (!iv || !ct) return null;
  try {
    const pt = await subtle().decrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: enc.encode(aad), tagLength: 128 }, key, ct as BufferSource);
    return new Uint8Array(pt);
  } catch { return null; }
}
const aesKey = (raw: Uint8Array) => subtle().importKey('raw', raw as BufferSource, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

// ---------- secrets ----------
export function checkPassword(p: unknown): string {
  if (typeof p !== 'string' || p.length < PASSWORD_MIN) throw new VaultError('weak-password', `Use a password of at least ${PASSWORD_MIN} characters.`);
  if (p.length > PASSWORD_MAX) throw new VaultError('weak-password', `Passwords can be at most ${PASSWORD_MAX} characters.`);
  return p;
}
function formatRecovery(raw: Uint8Array): string { return hex(raw).replace(/(.{8})(?=.)/g, '$1-'); }
function parseRecovery(s: string): Uint8Array | null {
  const h = typeof s === 'string' ? s.replace(/[\s-]/g, '').toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(h)) return null;
  return Uint8Array.from(h.match(/../g) as string[], (x) => parseInt(x, 16));
}
async function kdfKey(kdf: PasswordKdf, password: string): Promise<CryptoKey> {
  const salt = b64decode(kdf.salt) as Uint8Array;
  // Loaded on first use: only typing a story password needs it, and it keeps the start-up bundle smaller.
  const { argon2id } = await import('./argon2.ts');
  const out = await argon2id({ password, salt, parallelism: kdf.p, iterations: kdf.t, memorySize: kdf.m, hashLength: KEY_BYTES, outputType: 'binary' });
  try { return await aesKey(out); } finally { wipe(out); }
}
const newKdf = (cost: { m: number; t: number; p: number } = KDF_CREATE): PasswordKdf => ({
  alg: 'argon2id',
  m: Math.min(KDF_LIMITS.mMax, Math.max(KDF_LIMITS.mMin, Math.trunc(cost.m))),
  t: Math.min(KDF_LIMITS.tMax, Math.max(KDF_LIMITS.tMin, Math.trunc(cost.t))),
  p: Math.min(KDF_LIMITS.pMax, Math.max(KDF_LIMITS.pMin, Math.trunc(cost.p))),
  salt: b64encode(rand(SALT_BYTES)),
});

async function wrapKey(id: string, kind: SecretKind, kdf: KeyWrap['kdf'], wrapper: CryptoKey, raw: Uint8Array): Promise<KeyWrap> {
  const w = { kind, kdf };
  return { ...w, key: await seal(wrapper, raw, aadWrap(id, w)) };
}

// ---------- v1 story/media parts (read and password-change only; new writes are v2) ----------
async function sealStoryV1(key: CryptoKey, meta: VaultMeta, text: string, rev: string): Promise<Sealed> {
  if (typeof text !== 'string') throw new VaultError('invalid-input', 'Story text must be a string.');
  const plain = enc.encode(JSON.stringify({ mediaRev: rev, text }));
  if (plain.length > MAX_STORY_PLAIN_BYTES) { wipe(plain); throw new VaultError('too-large', 'Story text is too large for a vault (4 MB limit).'); }
  try { return await seal(key, plain, aadStoryV1(meta, rev)); } finally { wipe(plain); }
}
async function openStoryV1(key: CryptoKey, env: VaultEnvelopeV1): Promise<string> {
  const plain = await open(key, env.parts.story, aadStoryV1(env.story, env.parts.media.rev));
  if (!plain) throw new VaultError('corrupt', 'The vault is damaged or has been modified.');
  try {
    const o = JSON.parse(dec.decode(plain)) as { mediaRev?: unknown; text?: unknown };
    if (!o || typeof o.text !== 'string' || o.mediaRev !== env.parts.media.rev || Object.keys(o).length !== 2) throw 0;
    return o.text;
  } catch { throw new VaultError('corrupt', 'The vault is damaged or has been modified.'); } finally { wipe(plain); }
}
async function sealMediaV1(key: CryptoKey, id: string, media: VaultMediaItem[]): Promise<Sealed & { rev: string }> {
  const rev = hex(rand(16));
  const packed = packMedia(media);
  try { return { ...(await seal(key, packed, aadMediaV1(id, rev))), rev }; } finally { wipe(packed); }
}
async function openMediaV1(key: CryptoKey, env: VaultEnvelopeV1): Promise<VaultMediaItem[]> {
  const packed = await open(key, env.parts.media, aadMediaV1(env.story.id, env.parts.media.rev));
  if (!packed) throw new VaultError('corrupt', 'The vault is damaged or has been modified.');
  try { return unpackMedia(packed); } finally { wipe(packed); }
}

// ---------- v2 story part and per-image blobs ----------
function checkIndex(index: MediaIndex): void {
  if (!(index instanceof Map) || index.size > MAX_MEDIA_COUNT_V2) throw new VaultError('invalid-media', 'Too many images.');
  let total = 0;
  for (const [id, m] of index) {
    if (!MEDIA_ID_RE.test(id) || !m || !IMAGE_TYPES.has(m.type) || !Number.isInteger(m.size) || m.size < 1 || m.size > MAX_MEDIA_ITEM_BYTES) {
      throw new VaultError('invalid-media', 'Media index entry is invalid.');
    }
    total += m.size;
  }
  if (total > MAX_MEDIA_TOTAL_BYTES_V2) throw new VaultError('invalid-media', 'Images exceed the per-story limit.');
}
const indexObject = (index: MediaIndex): Record<string, MediaMeta> =>
  Object.fromEntries([...index].map(([id, m]) => [id, { type: m.type, size: m.size }]));

async function sealStoryV2(key: CryptoKey, meta: VaultMeta, text: string, index: MediaIndex): Promise<Sealed> {
  if (typeof text !== 'string') throw new VaultError('invalid-input', 'Story text must be a string.');
  checkIndex(index);
  const idx = JSON.stringify(indexObject(index));
  if (idx.length > MAX_STORY_INDEX_BYTES) throw new VaultError('invalid-media', 'Media index is too large.');
  const plain = enc.encode(JSON.stringify({ text, media: JSON.parse(idx) }));
  if (plain.length > MAX_STORY_PLAIN_BYTES_V2 + idx.length + 32) { wipe(plain); throw new VaultError('too-large', 'Story text is too large for a vault (36 MB limit).'); }
  try { return await seal(key, plain, aadStoryV2(meta)); } finally { wipe(plain); }
}
async function openStoryV2(key: CryptoKey, env: VaultEnvelopeV2): Promise<{ text: string; index: MediaIndex }> {
  const corrupt = () => new VaultError('corrupt', 'The vault is damaged or has been modified.');
  const plain = await open(key, env.parts.story, aadStoryV2(env.story));
  if (!plain) throw corrupt();
  try {
    const o = JSON.parse(dec.decode(plain)) as { text?: unknown; media?: unknown };
    if (!o || typeof o !== 'object' || Object.keys(o).length !== 2 || typeof o.text !== 'string' || !o.media || typeof o.media !== 'object' || Array.isArray(o.media)) throw 0;
    const index: MediaIndex = new Map();
    for (const [id, v] of Object.entries(o.media as Record<string, unknown>)) {
      const m = v as { type?: unknown; size?: unknown };
      if (!m || typeof m !== 'object' || Object.keys(m).length !== 2 || typeof m.type !== 'string' || typeof m.size !== 'number') throw 0;
      index.set(id, { type: m.type, size: m.size });
    }
    checkIndex(index);
    if (index.size !== env.media.length || !env.media.every((id) => index.has(id))) throw 0;
    return { text: o.text, index };
  } catch { throw corrupt(); } finally { wipe(plain); }
}

/** Encrypts one image into an immutable blob: "SNM1" | IV | AES-GCM ciphertext+tag. The caller stores it before referencing its id. */
export async function sealMediaBlob(key: CryptoKey, storyId: string, item: VaultMediaItem): Promise<Uint8Array> {
  const type = checkItem(item);
  if (!MEDIA_ID_RE.test(item.id)) throw new VaultError('invalid-media', 'Images in a version 2 vault need a fresh random id.');
  const iv = rand(IV_BYTES);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: enc.encode(aadBlob(storyId, item.id, type)), tagLength: 128 }, key, item.bytes as BufferSource));
  const out = new Uint8Array(MEDIA_MAGIC.length + IV_BYTES + ct.length);
  out.set(enc.encode(MEDIA_MAGIC), 0);
  out.set(iv, MEDIA_MAGIC.length);
  out.set(ct, MEDIA_MAGIC.length + IV_BYTES);
  return out;
}

/** Decrypts and verifies one blob against the story index entry (type, size, content sniff). Throws VaultError corrupt/invalid-media. */
export async function openMediaBlob(key: CryptoKey, storyId: string, mediaId: string, meta: MediaMeta, blob: Uint8Array): Promise<Uint8Array> {
  const bad = () => new VaultError('corrupt', 'An image is damaged or has been modified.');
  if (!MEDIA_ID_RE.test(mediaId)) throw bad();
  if (!(blob instanceof Uint8Array) || blob.length <= MEDIA_BLOB_OVERHEAD || blob.length > MEDIA_BLOB_OVERHEAD + MAX_MEDIA_ITEM_BYTES) throw bad();
  for (let i = 0; i < MEDIA_MAGIC.length; i++) if (blob[i] !== MEDIA_MAGIC.charCodeAt(i)) throw bad();
  const iv = blob.subarray(MEDIA_MAGIC.length, MEDIA_MAGIC.length + IV_BYTES);
  const ct = blob.subarray(MEDIA_MAGIC.length + IV_BYTES);
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: enc.encode(aadBlob(storyId, mediaId, meta.type)), tagLength: 128 }, key, ct as BufferSource));
  } catch { throw bad(); }
  if (plain.length !== meta.size) { wipe(plain); throw bad(); }
  const s = sniffImage(plain);
  if (!s.ok || s.type !== meta.type) { wipe(plain); throw bad(); }
  return plain;
}

/** Re-encrypts a blob for a different story id/key (duplicate, keep-separate, import): AAD binds the story id. */
export async function resealMediaBlob(fromKey: CryptoKey, fromStoryId: string, toKey: CryptoKey, toStoryId: string, mediaId: string, meta: MediaMeta, blob: Uint8Array): Promise<Uint8Array> {
  const bytes = await openMediaBlob(fromKey, fromStoryId, mediaId, meta, blob);
  try { return await sealMediaBlob(toKey, toStoryId, { id: mediaId, type: meta.type, bytes }); } finally { wipe(bytes); }
}

const checkSize = <T extends VaultEnvelope>(e: T): T => { serializeEnvelope(e); return e; };

/** Derive the wrapper key from a secret and unwrap the raw data key (caller must wipe the returned bytes). */
async function unwrapRaw(env: VaultEnvelope, secret: string, kind: SecretKind): Promise<Uint8Array> {
  const wrap = env.wraps.find((w) => w.kind === kind);
  if (!wrap) throw new VaultError('no-such-wrap', kind === 'recovery' ? 'This vault has no recovery key.' : 'This vault has no password.');
  const wrong = new VaultError(kind === 'recovery' ? 'wrong-recovery-key' : 'wrong-password',
    kind === 'recovery' ? 'That recovery key is not correct for this vault.' : 'Incorrect password, or the vault was modified.');
  let wrapper: CryptoKey;
  if (wrap.kdf.alg === 'argon2id') {
    if (typeof secret !== 'string' || secret.length > PASSWORD_MAX) throw wrong;
    wrapper = await kdfKey(wrap.kdf, secret);
  } else {
    const raw = parseRecovery(secret);
    if (!raw) throw wrong;
    try { wrapper = await aesKey(raw); } finally { wipe(raw); }
  }
  const raw = await open(wrapper, wrap.key, aadWrap(env.story.id, wrap));
  if (!raw || raw.length !== KEY_BYTES) throw wrong;
  return raw;
}

/** A fresh recovery secret for sharing across a batch of vaults; `text` is shown to the user once and never stored. */
export function generateRecoveryKey(): { raw: Uint8Array; text: string } {
  const raw = rand(KEY_BYTES);
  return { raw, text: formatRecovery(raw) };
}

/** A fresh v2 image id (128 random bits), distinct from every id in `taken`. */
export function newMediaId(taken: { has(id: string): boolean } = new Set()): string {
  let id = hex(rand(16));
  while (taken.has(id)) id = hex(rand(16));
  return id;
}

/**
 * Gives every image entering a version 2 story a fresh random id, so ids the server sees are never derived from image
 * content (legacy ids are SHA-256 hashes) and never shared with another story. Every string value in the JSON story text
 * that equals an old id (the same rule the app uses to find image references) is rewritten. Bytes are shared, not copied.
 */
export function rekeyMedia(text: string, media: VaultMediaItem[]): { text: string; media: VaultMediaItem[]; ids: Map<string, string> } {
  if (!Array.isArray(media) || media.length > MAX_MEDIA_COUNT_V2) throw new VaultError('invalid-media', 'Too many images.');
  const ids = new Map<string, string>();
  const taken = new Set<string>();
  for (const m of media) {
    if (!m || typeof m.id !== 'string' || ids.has(m.id)) throw new VaultError('invalid-media', 'Duplicate media identifier.');
    const id = newMediaId(taken);
    taken.add(id);
    ids.set(m.id, id);
  }
  if (ids.size === 0) return { text, media: [], ids };
  if (typeof text !== 'string') throw new VaultError('invalid-input', 'Story text must be a string.');
  let root: unknown;
  try { root = JSON.parse(text); } catch { throw new VaultError('invalid-input', 'A story with images must be JSON.'); }
  const swap = (v: unknown) => (typeof v === 'string' ? ids.get(v) : undefined);
  const holder = [root];
  const stack: unknown[] = [holder];
  while (stack.length) {
    const v = stack.pop();
    if (Array.isArray(v)) {
      for (let i = 0; i < v.length; i++) { const n = swap(v[i]); if (n !== undefined) v[i] = n; else if (v[i] && typeof v[i] === 'object') stack.push(v[i]); }
    } else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const k of Object.keys(o)) { const n = swap(o[k]); if (n !== undefined) o[k] = n; else if (o[k] && typeof o[k] === 'object') stack.push(o[k]); }
    }
  }
  return { text: JSON.stringify(holder[0]), media: media.map((m) => ({ id: ids.get(m.id)!, type: m.type, bytes: m.bytes })), ids };
}

export interface CreateVaultOptions {
  /** Called after each image is sealed (count only, never content). */
  onSealed?: (done: number, total: number) => void;
  /** Optional Argon2id cost override within KDF_LIMITS (e.g. 64 MiB for Master Vault). */
  kdf?: { m: number; t: number; p: number };
}

async function sealAllBlobs(key: CryptoKey, storyId: string, media: VaultMediaItem[], onSealed?: CreateVaultOptions['onSealed']): Promise<{ index: MediaIndex; blobs: Map<string, Uint8Array> }> {
  if (!Array.isArray(media) || media.length > MAX_MEDIA_COUNT_V2) throw new VaultError('invalid-media', 'Too many images.');
  const index: MediaIndex = new Map();
  const blobs = new Map<string, Uint8Array>();
  for (const it of media) {
    const type = checkItem(it);
    if (index.has(it.id)) throw new VaultError('invalid-media', 'Duplicate media identifier.');
    index.set(it.id, { type, size: it.bytes.length });
    checkIndex(index);
    blobs.set(it.id, await sealMediaBlob(key, storyId, it));
    onSealed?.(blobs.size, media.length);
  }
  return { index, blobs };
}

/** Quotes inside a JSON string are escaped, so nothing written in the story can match this. */
const runsMark = (storyText: string): { playthroughs?: true } => (storyText.includes('"playthrough":{') ? { playthroughs: true } : {});

/**
 * Creates a new version 2 vault. `meta` identifiers are preserved verbatim; the recovery key (if requested) is returned once and never stored.
 * `recovery` may be a caller-supplied 32-byte key from generateRecoveryKey (batch import/migration): it is wrapped but not returned or wiped here.
 * `media` items are sealed into separate blobs (returned in `blobs`); the envelope only lists their ids.
 */
export async function createVault(meta: VaultMeta, storyText: string, media: VaultMediaItem[], password: string, recovery: boolean | Uint8Array = false, opts: CreateVaultOptions = {}): Promise<CreateResult> {
  const m = validateMeta(meta);
  checkPassword(password);
  if (recovery instanceof Uint8Array && recovery.length !== KEY_BYTES) throw new VaultError('invalid-input', 'Invalid recovery key.');
  const raw = rand(KEY_BYTES);
  const supplied = recovery instanceof Uint8Array;
  const recRaw = supplied ? recovery : recovery ? rand(KEY_BYTES) : undefined;
  try {
    const key = await aesKey(raw);
    const kdf = newKdf(opts.kdf);
    const wraps: KeyWrap[] = [await wrapKey(m.id, 'password', kdf, await kdfKey(kdf, password), raw)];
    if (recRaw) wraps.push(await wrapKey(m.id, 'recovery', { alg: 'raw' }, await aesKey(recRaw), raw));
    const rk = rekeyMedia(storyText, media ?? []);
    const { index, blobs } = await sealAllBlobs(key, m.id, rk.media, opts.onSealed);
    const storyPart = await sealStoryV2(key, m, rk.text, index);
    const envelope = checkSize<VaultEnvelopeV2>({ format: VAULT_FORMAT, version: VAULT_VERSION_2, story: m, wraps, parts: { story: storyPart }, media: [...index.keys()], ...runsMark(rk.text) });
    return { envelope, key, blobs, storyText: rk.text, ids: rk.ids, ...(recRaw && !supplied ? { recoveryKey: formatRecovery(recRaw) } : {}) };
  } finally { wipe(raw); if (recRaw && !supplied) wipe(recRaw); }
}

/**
 * Legacy writer for version 1 vaults (one sealed media part). Production never writes v1; this exists so migration and
 * compatibility tests can produce authentic previous-release envelopes.
 */
export async function createVaultV1(meta: VaultMeta, storyText: string, media: VaultMediaItem[], password: string, recovery: boolean | Uint8Array = false): Promise<{ envelope: VaultEnvelopeV1; key: CryptoKey; recoveryKey?: string }> {
  const m = validateMeta(meta);
  checkPassword(password);
  const raw = rand(KEY_BYTES);
  const supplied = recovery instanceof Uint8Array;
  const recRaw = supplied ? recovery : recovery ? rand(KEY_BYTES) : undefined;
  try {
    const key = await aesKey(raw);
    const kdf = newKdf();
    const wraps: KeyWrap[] = [await wrapKey(m.id, 'password', kdf, await kdfKey(kdf, password), raw)];
    if (recRaw) wraps.push(await wrapKey(m.id, 'recovery', { alg: 'raw' }, await aesKey(recRaw), raw));
    const mediaPart = await sealMediaV1(key, m.id, media ?? []);
    const storyPart = await sealStoryV1(key, m, storyText, mediaPart.rev);
    const envelope = checkSize<VaultEnvelopeV1>({ format: VAULT_FORMAT, version: VAULT_VERSION, story: m, wraps, parts: { story: storyPart, media: mediaPart } });
    return { envelope, key, ...(recRaw && !supplied ? { recoveryKey: formatRecovery(recRaw) } : {}) };
  } finally { wipe(raw); if (recRaw && !supplied) wipe(recRaw); }
}

async function openWithKey(env: VaultEnvelope, key: CryptoKey, withMedia: boolean): Promise<Omit<UnlockResult, 'key'>> {
  if (env.version === VAULT_VERSION) {
    const storyText = await openStoryV1(key, env);
    const media = withMedia ? await openMediaV1(key, env) : [];
    const index: MediaIndex = new Map();
    if (withMedia) for (const it of media) index.set(it.id, { type: it.type, size: it.bytes.length });
    return { story: env.story, storyText, media, index, version: 1 };
  }
  const { text, index } = await openStoryV2(key, env);
  return { story: env.story, storyText: text, media: [], index, version: 2 };
}

/** Unlocks with the password (default) or the recovery key. Throws VaultError wrong-password/wrong-recovery-key/corrupt. */
export async function unlockVault(envelope: VaultEnvelope, secret: string, kind: SecretKind = 'password'): Promise<UnlockResult> {
  const env = assertEnvelope(envelope);
  const raw = await unwrapRaw(env, secret, kind);
  let key: CryptoKey;
  try { key = await aesKey(raw); } finally { wipe(raw); }
  return { key, ...(await openWithKey(env, key, true)) };
}

/** Opens an envelope with an already unwrapped data key (e.g. a newer copy or sealed conflict copy of an open story). */
export async function openVaultWithKey(envelope: VaultEnvelope, key: CryptoKey, withMedia = true): Promise<Omit<UnlockResult, 'key'>> {
  return openWithKey(assertEnvelope(envelope), key, withMedia);
}

/**
 * Reseals the story (new IV, new authenticated metadata).
 * Version 2: `media` is the new image index (undefined keeps the existing one); the blobs themselves are managed with sealMediaBlob.
 * Version 1 (legacy, until converted): `media` is the array of images to repack (undefined keeps the sealed media part).
 */
export async function updateVault<E extends VaultEnvelope>(
  envelope: E,
  key: CryptoKey,
  meta: VaultMeta,
  storyText: string,
  media?: VaultMediaItem[] | MediaIndex,
  opts?: { verifiedKey?: boolean },
): Promise<E> {
  const env = assertEnvelope(envelope);
  const m = validateMeta(meta);
  if (m.id !== env.story.id || m.createdAt !== env.story.createdAt) throw new VaultError('invalid-input', 'Story id and creation time cannot change.');
  if (env.version === VAULT_VERSION) {
    if (media instanceof Map) throw new VaultError('invalid-input', 'Convert the vault before changing its image index.');
    if (!opts?.verifiedKey) await openStoryV1(key, env); // proves the key matches this envelope before anything is replaced
    const mediaPart = media === undefined ? env.parts.media : await sealMediaV1(key, m.id, media);
    const storyPart = await sealStoryV1(key, m, storyText, mediaPart.rev);
    return checkSize<VaultEnvelopeV1>({ ...env, story: m, parts: { story: storyPart, media: mediaPart } }) as E;
  }
  if (Array.isArray(media)) throw new VaultError('invalid-input', 'Images are sealed individually; pass the image index.');
  const index = opts?.verifiedKey && media instanceof Map ? media : (media ?? (await openStoryV2(key, env)).index);
  if (!opts?.verifiedKey && media instanceof Map) await openStoryV2(key, env);
  const storyPart = await sealStoryV2(key, m, storyText, index);
  const { playthroughs: _mark, ...rest } = env;
  return checkSize<VaultEnvelopeV2>({ ...rest, story: m, parts: { story: storyPart }, media: [...index.keys()], ...runsMark(storyText) }) as E;
}

/**
 * Converts a version 1 vault to version 2 under the same data key: every image becomes its own blob under a fresh random id
 * (references in the story text are rewritten; see rekeyMedia) and the story part is
 * resealed (advanced updatedAt, so sync sees the change). All wraps are kept as they are (wrap AAD does not depend on the
 * envelope version), so the recovery key keeps working. The input is not modified. The caller must persist all blobs
 * before the returned envelope and keep the v1 copy until the v2 copy is safely stored.
 */
export type ConvertResult = CreateResult & { storyText: string; media: VaultMediaItem[] };

/** Like convertToV2 with an already unwrapped data key. `media` returns the decrypted images (the caller wipes them). */
export async function convertWithKey(envelope: VaultEnvelope, key: CryptoKey): Promise<ConvertResult> {
  const env = assertEnvelope(envelope);
  if (env.version !== VAULT_VERSION) throw new VaultError('invalid-input', 'Vault is already converted.');
  const text0 = await openStoryV1(key, env);
  const media0 = await openMediaV1(key, env);
  let rk: ReturnType<typeof rekeyMedia>;
  try { rk = rekeyMedia(text0, media0); } catch (e) { for (const m of media0) wipe(m.bytes); throw e; }
  const { text, media } = rk;
  const { index, blobs } = await sealAllBlobs(key, env.story.id, media);
  const story: VaultMeta = { ...env.story, updatedAt: Math.max(Date.now(), env.story.updatedAt + 1) };
  const wraps = env.wraps.map((w) => ({ ...w }));
  const storyPart = await sealStoryV2(key, story, text, index);
  const out = checkSize<VaultEnvelopeV2>({ format: VAULT_FORMAT, version: VAULT_VERSION_2, story, wraps, parts: { story: storyPart }, media: [...index.keys()] });
  return { envelope: out, key, blobs, storyText: text, media, ids: rk.ids };
}

export async function convertToV2(envelope: VaultEnvelope, secret: string, kind: SecretKind = 'password'): Promise<ConvertResult> {
  const env = assertEnvelope(envelope);
  if (env.version !== VAULT_VERSION) throw new VaultError('invalid-input', 'Vault is already converted.');
  const raw = await unwrapRaw(env, secret, kind);
  try { return await convertWithKey(env, await aesKey(raw)); } finally { wipe(raw); }
}

/**
 * Replaces the password wrap using the current password (or recovery key). Recovery wrap is retained; media ciphertext is untouched;
 * the story part is resealed with an advanced updatedAt so sync sees the change.
 */
export async function changePassword<E extends VaultEnvelope>(envelope: E, currentSecret: string, newPassword: string, kind: SecretKind = 'password', kdfCost?: { m: number; t: number; p: number }): Promise<E> {
  const env = assertEnvelope(envelope);
  checkPassword(newPassword);
  const raw = await unwrapRaw(env, currentSecret, kind);
  try {
    const key = await aesKey(raw);
    const kdf = newKdf(kdfCost);
    const pw = await wrapKey(env.story.id, 'password', kdf, await kdfKey(kdf, newPassword), raw);
    const story: VaultMeta = { ...env.story, updatedAt: Math.max(Date.now(), env.story.updatedAt + 1) };
    const wraps = env.wraps.map((w) => (w.kind === 'password' ? pw : w));
    if (env.version === VAULT_VERSION) {
      const text = await openStoryV1(key, env);
      const storyPart = await sealStoryV1(key, story, text, env.parts.media.rev);
      return checkSize<VaultEnvelopeV1>({ ...env, story, wraps, parts: { story: storyPart, media: env.parts.media } }) as E;
    }
    const { text, index } = await openStoryV2(key, env);
    const storyPart = await sealStoryV2(key, story, text, index);
    return checkSize<VaultEnvelopeV2>({ ...env, story, wraps, parts: { story: storyPart } }) as E;
  } finally { wipe(raw); }
}
