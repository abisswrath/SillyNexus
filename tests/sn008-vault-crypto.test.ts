import { describe, expect, it } from 'vitest';
import * as nodeCrypto from 'node:crypto';
import { argon2id } from 'hash-wasm';
import { changePassword, createVaultV1 as createVault, unlockVault, updateVault, VaultError } from '../src/core/vaultCrypto.ts';
import {
  b64decode, b64encode, isEnvelopeText, packMedia, parseEnvelope, serializeEnvelope, unpackMedia,
} from '../src/core/vaultEnvelope.ts';
import type { VaultEnvelopeV1 as VaultEnvelope, VaultMediaItem } from '../src/core/vaultEnvelope.ts';

const PW = 'correct horse battery staple';
const MARKER = 'PLAINTEXT-MARKER-Æ’9';
const meta = { id: 'story_1', title: 'Title', createdAt: 1000, updatedAt: 2000 };
const png = (n = 40, fill = 1) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(n).fill(fill)]);
const img = (id: string, fill = 1): VaultMediaItem => ({ id, type: 'image/png', bytes: png(40, fill) });
const M1 = 'a'.repeat(32);
const clone = (e: VaultEnvelope): VaultEnvelope => JSON.parse(JSON.stringify(e));
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return e instanceof VaultError ? e.code : `other:${String(e)}`; } };
const flip = (s: string) => { const b = b64decode(s)!; b[0] = (b[0] ?? 0) ^ 1; return b64encode(b); };
const nth = <T>(a: readonly T[], i: number): T => { const v = a[i]; if (v === undefined) throw new Error(`fixture index ${i} missing`); return v; };
type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
type JObj = { [k: string]: Json };
const obj = (j: Json | undefined): JObj => { if (j !== null && typeof j === 'object' && !Array.isArray(j)) return j; throw new Error('fixture: object expected'); };
const arr = (j: Json | undefined): Json[] => { if (Array.isArray(j)) return j; throw new Error('fixture: array expected'); };
const str = (j: Json | undefined): string => { if (typeof j === 'string') return j; throw new Error('fixture: string expected'); };

describe('SN-008V known answers and interoperability', () => {
  it('AES-256-GCM matches the McGrew-Viega test case 14 vector', async () => {
    const key = await crypto.subtle.importKey('raw', new Uint8Array(32), 'AES-GCM', false, ['encrypt']);
    const out = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12), tagLength: 128 }, key, new Uint8Array(16)));
    expect(Buffer.from(out).toString('hex')).toBe('cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919');
  });

  // Skipped (visibly) on Node builds without node:crypto.argon2Sync (added in Node 24.7); production uses hash-wasm on Node >= 24 regardless.
  it.skipIf(typeof nodeCrypto.argon2Sync !== 'function')('hash-wasm Argon2id agrees with node:crypto.argon2Sync, and the envelope opens with an independent AES-GCM implementation', async () => {
    const argon2Sync = nodeCrypto.argon2Sync;
    const salt = new Uint8Array(16).fill(7);
    const mine = await argon2id({ password: PW, salt, parallelism: 1, iterations: 2, memorySize: 19456, hashLength: 32, outputType: 'binary' });
    const ref = argon2Sync('argon2id', { message: PW, nonce: Buffer.from(salt), parallelism: 1, tagLength: 32, memory: 19456, passes: 2 });
    expect(Buffer.from(mine).equals(ref)).toBe(true);

    const { envelope } = await createVault(meta, MARKER, [], PW);
    const w = nth(envelope.wraps, 0);
    if (w.kdf.alg !== 'argon2id') throw new Error('kdf');
    const wk = argon2Sync('argon2id', { message: PW, nonce: Buffer.from(w.kdf.salt, 'base64'), parallelism: w.kdf.p, tagLength: 32, memory: w.kdf.m, passes: w.kdf.t });
    const open = (key: Buffer, s: { iv: string; ct: string }, aad: unknown[]) => {
      const ct = Buffer.from(s.ct, 'base64');
      const d = nodeCrypto.createDecipheriv('aes-256-gcm', key, Buffer.from(s.iv, 'base64'));
      d.setAAD(Buffer.from(JSON.stringify(aad)));
      d.setAuthTag(ct.subarray(ct.length - 16));
      return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
    };
    const raw = open(wk, w.key, ['sillynexus.vault', 1, 'wrap', 'story_1', 'password', ['argon2id', w.kdf.m, w.kdf.t, w.kdf.p, w.kdf.salt]]);
    const s = envelope.story;
    const plain = open(raw, envelope.parts.story, ['sillynexus.vault', 1, 'story', 'story_1', s.title, s.createdAt, s.updatedAt, envelope.parts.media.rev]);
    expect(JSON.parse(plain.toString('utf8'))).toEqual({ mediaRev: envelope.parts.media.rev, text: MARKER });
  }, 30000);
});

describe('SN-008V roundtrips and privacy', () => {
  it('password + recovery roundtrip; no plaintext, secrets or media types in the envelope', async () => {
    const media = [img(M1), img('b'.repeat(40), 9)];
    const r = await createVault(meta, MARKER, media, PW, true);
    expect(r.recoveryKey).toMatch(/^([0-9a-f]{8}-){7}[0-9a-f]{8}$/);
    const text = serializeEnvelope(r.envelope);
    for (const s of [MARKER, PW, r.recoveryKey!, r.recoveryKey!.replaceAll('-', ''), 'image/png', M1]) expect(text).not.toContain(s);
    expect(isEnvelopeText(text)).toBe(true);
    expect(isEnvelopeText('{"format":"other"}')).toBe(false);
    const parsed = parseEnvelope(text);
    expect(parsed.ok).toBe(true);
    const u = await unlockVault((parsed as { envelope: VaultEnvelope }).envelope, PW);
    expect(u.storyText).toBe(MARKER);
    expect(u.media.map((m) => m.id)).toEqual([M1, 'b'.repeat(40)]);
    expect(Array.from(nth(u.media, 1).bytes)).toEqual(Array.from(png(40, 9)));
    expect(u.key.extractable).toBe(false);
    const rec = await unlockVault(r.envelope, r.recoveryKey!.toUpperCase(), 'recovery');
    expect(rec.storyText).toBe(MARKER);
  }, 30000);

  it('wrong password / recovery key / missing wrap give safe explicit errors', async () => {
    const r = await createVault(meta, 'x', [], PW, true);
    let e: unknown;
    try { await unlockVault(r.envelope, 'wrong password!!'); } catch (x) { e = x; }
    expect(e).toBeInstanceOf(VaultError);
    if (!(e instanceof VaultError)) throw new Error('expected VaultError');
    expect(e.code).toBe('wrong-password');
    expect(e.message).not.toContain('wrong password');
    expect(await code(unlockVault(r.envelope, '0'.repeat(64), 'recovery'))).toBe('wrong-recovery-key');
    expect(await code(unlockVault(r.envelope, 'not hex', 'recovery'))).toBe('wrong-recovery-key');
    const noRec = await createVault(meta, 'x', [], PW);
    expect(await code(unlockVault(noRec.envelope, '0'.repeat(64), 'recovery'))).toBe('no-such-wrap');
  }, 30000);

  it('rejects weak passwords and enforces password bounds', async () => {
    expect(await code(createVault(meta, 'x', [], 'short'))).toBe('weak-password');
    expect(await code(createVault(meta, 'x', [], 'p'.repeat(1025)))).toBe('weak-password');
  });

  it('every bound metadata field and part is authenticated', async () => {
    const r = await createVault(meta, 'x', [img(M1)], PW, true);
    const other = await createVault({ ...meta, id: 'story_2' }, 'y', [img(M1)], PW, true);
    const rk = r.recoveryKey!;
    const mut: Record<string, (e: VaultEnvelope) => void> = {
      title: (e) => { e.story.title = 'Evil'; },
      createdAt: (e) => { e.story.createdAt += 1; },
      updatedAt: (e) => { e.story.updatedAt += 1; },
      storyId: (e) => { e.story.id = 'story_2'; },
      mediaRev: (e) => { e.parts.media.rev = 'f'.repeat(32); },
      storyIv: (e) => { e.parts.story.iv = flip(e.parts.story.iv); },
      storyCt: (e) => { e.parts.story.ct = flip(e.parts.story.ct); },
      mediaIv: (e) => { e.parts.media.iv = flip(e.parts.media.iv); },
      mediaCt: (e) => { e.parts.media.ct = flip(e.parts.media.ct); },
      swapStoryPart: (e) => { e.parts.story = other.envelope.parts.story; },
      swapMediaPart: (e) => { e.parts.media = other.envelope.parts.media; },
      wrapCt: (e) => { const k = nth(e.wraps, 1).key; k.ct = flip(k.ct); },
    };
    for (const [name, f] of Object.entries(mut)) {
      const e = clone(r.envelope);
      f(e);
      const c = await code(unlockVault(e, rk, 'recovery'));
      expect(['corrupt', 'wrong-recovery-key'], name).toContain(c);
    }
    // wrap KDF parameters are bound too
    const e = clone(r.envelope);
    const pwKdf = nth(e.wraps, 0).kdf;
    if (pwKdf.alg === 'argon2id') pwKdf.t = 3;
    expect(await code(unlockVault(e, PW))).toBe('wrong-password');
  }, 60000);

  it('uses fresh IVs, salts, data keys and media revisions per seal', async () => {
    const a = await createVault(meta, 'same', [img(M1)], PW);
    const b = await createVault(meta, 'same', [img(M1)], PW);
    expect(a.envelope.parts.story.iv).not.toBe(b.envelope.parts.story.iv);
    expect(a.envelope.parts.story.ct).not.toBe(b.envelope.parts.story.ct);
    expect(a.envelope.parts.media.rev).not.toBe(b.envelope.parts.media.rev);
    expect(JSON.stringify(nth(a.envelope.wraps, 0).kdf)).not.toBe(JSON.stringify(nth(b.envelope.wraps, 0).kdf));
    const u1 = await updateVault(a.envelope, a.key, { ...meta, updatedAt: 3000 }, 'same');
    const u2 = await updateVault(a.envelope, a.key, { ...meta, updatedAt: 3000 }, 'same');
    expect(u1.parts.story.iv).not.toBe(u2.parts.story.iv);
  }, 30000);
});

describe('SN-008V update and password rotation', () => {
  it('text update keeps media ciphertext/rev; supplied media reseals', async () => {
    const r = await createVault(meta, 'v1', [img(M1)], PW);
    const u = await updateVault(r.envelope, r.key, { ...meta, title: 'New', updatedAt: 5000 }, 'v2');
    expect(u.parts.media).toEqual(r.envelope.parts.media);
    expect(u.story.title).toBe('New');
    expect((await unlockVault(u, PW)).storyText).toBe('v2');
    const m = await updateVault(u, r.key, { ...meta, title: 'New', updatedAt: 6000 }, 'v3', [img('c'.repeat(16), 3)]);
    expect(m.parts.media.rev).not.toBe(u.parts.media.rev);
    expect(m.parts.media.ct).not.toBe(u.parts.media.ct);
    const un = await unlockVault(m, PW);
    expect(un.media.map((x) => x.id)).toEqual(['c'.repeat(16)]);
    expect(await code(updateVault(m, r.key, { ...meta, id: 'other' }, 'x'))).toBe('invalid-input');
    const wrongKey = (await createVault({ ...meta, id: 'z' }, '', [], PW)).key;
    expect(await code(updateVault(m, wrongKey, { ...meta, updatedAt: 7000 }, 'x'))).toBe('corrupt');
  }, 60000);

  it('rotation: old password fails, new works, recovery kept, media unchanged, updatedAt advances', async () => {
    const r = await createVault(meta, 'text', [img(M1)], PW, true);
    const n = await changePassword(r.envelope, PW, 'a brand new passphrase');
    expect(n.story.updatedAt).toBeGreaterThan(r.envelope.story.updatedAt);
    expect(n.parts.media).toEqual(r.envelope.parts.media);
    expect(n.wraps.find((w) => w.kind === 'recovery')).toEqual(r.envelope.wraps[1]);
    expect(await code(unlockVault(n, PW))).toBe('wrong-password');
    expect((await unlockVault(n, 'a brand new passphrase')).storyText).toBe('text');
    expect((await unlockVault(n, r.recoveryKey!, 'recovery')).media).toHaveLength(1);
    const viaRecovery = await changePassword(n, r.recoveryKey!, 'yet another passphrase', 'recovery');
    expect((await unlockVault(viaRecovery, 'yet another passphrase')).storyText).toBe('text');
    expect(await code(changePassword(n, 'bad current pass', 'x'.repeat(12)))).toBe('wrong-password');
  }, 90000);
});

describe('SN-008V limits and hostile envelopes', () => {
  it('rejects unsupported parameters, fields, versions and malformed values', async () => {
    const good = (await createVault(meta, 'x', [], PW, true)).envelope;
    const goodJson: JObj = obj(JSON.parse(JSON.stringify(good)));
    const bad = (f: (e: JObj) => void) => { const e: JObj = obj(JSON.parse(JSON.stringify(goodJson))); f(e); return parseEnvelope(JSON.stringify(e)); };
    const wrap = (e: JObj, i: number) => obj(arr(e.wraps)[i]);
    const kdf = (e: JObj) => obj(wrap(e, 0).kdf);
    const story = (e: JObj) => obj(e.story);
    const parts = (e: JObj) => obj(e.parts);
    const storyPart = (e: JObj) => obj(parts(e).story);
    expect(parseEnvelope(JSON.stringify(good)).ok).toBe(true);
    const cases: Array<[string, (e: JObj) => void, string?]> = [
      ['version', (e) => { e.version = 3; }, 'unsupported'],
      ['format', (e) => { e.format = 'x'; }],
      ['extra top key', (e) => { e.plaintext = 'x'; }],
      ['extra story key', (e) => { story(e).note = 'x'; }],
      ['extra part key', (e) => { storyPart(e).extra = 'x'; }],
      ['m low', (e) => { kdf(e).m = 1024; }, 'unsupported'],
      ['m high', (e) => { kdf(e).m = 65537; }, 'unsupported'],
      ['t high', (e) => { kdf(e).t = 7; }, 'unsupported'],
      ['t low', (e) => { kdf(e).t = 1; }, 'unsupported'],
      ['p high', (e) => { kdf(e).p = 5; }, 'unsupported'],
      ['alg', (e) => { kdf(e).alg = 'pbkdf2'; }, 'unsupported'],
      ['salt size', (e) => { kdf(e).salt = b64encode(new Uint8Array(8)); }],
      ['iv size', (e) => { storyPart(e).iv = b64encode(new Uint8Array(8)); }],
      ['noncanonical base64', (e) => { storyPart(e).ct = str(storyPart(e).ct).replace(/=+$/, ''); }],
      ['whitespace base64', (e) => { storyPart(e).ct = ' ' + str(storyPart(e).ct); }],
      ['id', (e) => { story(e).id = '../x'; }],
      ['title length', (e) => { story(e).title = 'x'.repeat(201); }],
      ['time float', (e) => { story(e).createdAt = 1.5; }],
      ['time negative', (e) => { story(e).updatedAt = -1; }],
      ['time unsafe', (e) => { story(e).updatedAt = 2 ** 53; }],
      ['two passwords', (e) => { arr(e.wraps).push(wrap(e, 0)); }],
      ['no wraps', (e) => { e.wraps = []; }],
      ['three wraps', (e) => { arr(e.wraps).push(wrap(e, 1), wrap(e, 1)); }],
      ['recovery with argon', (e) => { wrap(e, 1).kdf = kdf(e); }],
      ['wrap ct size', (e) => { obj(wrap(e, 0).key).ct = b64encode(new Uint8Array(20)); }],
      ['rev format', (e) => { obj(parts(e).media).rev = 'ABC'; }],
    ];
    for (const [name, f, c] of cases) {
      const r = bad(f);
      expect(r.ok, name).toBe(false);
      if (c && !r.ok) expect(r.code, name).toBe(c);
    }
    expect(parseEnvelope('{not json').ok).toBe(false);
    expect(parseEnvelope('x'.repeat(50 * 1024 * 1024 + 1)).ok).toBe(false);
  }, 30000);

  it('creation uses the mandated Argon2id parameters', async () => {
    const e = (await createVault(meta, 'x', [], PW)).envelope;
    expect(e.wraps).toHaveLength(1);
    expect(nth(e.wraps, 0).kdf).toMatchObject({ alg: 'argon2id', m: 19456, t: 2, p: 1 });
  });

  it('rejects oversize story text and bad metadata on create', async () => {
    expect(await code(createVault(meta, 'x'.repeat(4 * 1024 * 1024 + 1), [], PW))).toBe('too-large');
    expect(await code(createVault({ ...meta, id: 'bad id!' }, 'x', [], PW))).toBe('invalid-envelope');
  });
});

describe('SN-008V media packing', () => {
  it('roundtrips and keeps the documented binary layout', () => {
    const p = packMedia([img(M1), img('b'.repeat(16), 5)]);
    const hl = new DataView(p.buffer).getUint32(0, false);
    const header = JSON.parse(new TextDecoder().decode(p.subarray(4, 4 + hl)));
    expect(header).toEqual([{ id: M1, type: 'image/png', size: 48 }, { id: 'b'.repeat(16), type: 'image/png', size: 48 }]);
    expect(p.length).toBe(4 + hl + 96);
    expect(unpackMedia(p).map((m) => m.id)).toEqual([M1, 'b'.repeat(16)]);
    expect(unpackMedia(packMedia([]))).toEqual([]);
  });

  it('rejects corruption, duplicates, bad ids/types/signatures and size violations', () => {
    expect(() => packMedia([img(M1), img(M1)])).toThrow(VaultError);
    expect(() => packMedia([img('ABC')])).toThrow(VaultError);
    expect(() => packMedia([img('short')])).toThrow(VaultError);
    expect(() => packMedia([{ id: M1, type: 'image/jpeg', bytes: png() }])).toThrow(VaultError);
    expect(() => packMedia([{ id: M1, type: 'image/png', bytes: new Uint8Array([1, 2, 3]) }])).toThrow(VaultError);
    expect(() => packMedia([{ id: M1, type: 'image/png', bytes: png(8 * 1024 * 1024) }])).toThrow(VaultError);
    const big = png(8 * 1024 * 1024 - 8);
    expect(() => packMedia([0, 1, 2, 3, 4].map((i) => ({ id: String(i).repeat(16), type: 'image/png', bytes: big })))).toThrow(VaultError);
    const p = packMedia([img(M1)]);
    expect(() => unpackMedia(p.subarray(0, p.length - 1))).toThrow(VaultError);
    expect(() => unpackMedia(Uint8Array.from([...p, 0]))).toThrow(VaultError);
    expect(() => unpackMedia(new Uint8Array(2))).toThrow(VaultError);
    const huge = p.slice(); new DataView(huge.buffer).setUint32(0, 0xffffffff, false);
    expect(() => unpackMedia(huge)).toThrow(VaultError);
    const sig = p.slice(); sig[4 + new DataView(p.buffer).getUint32(0, false)] = 0;
    expect(() => unpackMedia(sig)).toThrow(VaultError);
    const dupHeader = new TextEncoder().encode(JSON.stringify([{ id: M1, type: 'image/png', size: 48 }, { id: M1, type: 'image/png', size: 48 }]));
    const dup = new Uint8Array(4 + dupHeader.length + 96); new DataView(dup.buffer).setUint32(0, dupHeader.length); dup.set(dupHeader, 4); dup.set(png(40), 4 + dupHeader.length); dup.set(png(40), 4 + dupHeader.length + 48);
    expect(() => unpackMedia(dup)).toThrow(VaultError);
  });
});
