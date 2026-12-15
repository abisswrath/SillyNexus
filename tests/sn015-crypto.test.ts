import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  changePassword, convertToV2, createVault, createVaultV1, openMediaBlob, openVaultWithKey, rekeyMedia, resealMediaBlob, sealMediaBlob,
  unlockVault, updateVault, VaultError,
} from '../src/core/vaultCrypto.ts';
import type { CreateResult, MediaIndex } from '../src/core/vaultCrypto.ts';
import {
  b64decode, b64encode, isEnvelopeText, MAX_ENVELOPE_V2_BYTES, parseBundle, parseEnvelope, serializeBundle, serializeEnvelope,
} from '../src/core/vaultEnvelope.ts';
import type { VaultEnvelopeV2 } from '../src/core/vaultEnvelope.ts';
import { hexId, img, IMG_MARKER, MARKER, meta, nth, PW, PW2, png } from './sn015-fixtures.ts';

const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return e instanceof VaultError ? e.code : `other:${String(e)}`; } };
const clone = <T>(e: T): T => JSON.parse(JSON.stringify(e)) as T;
const M1 = hexId(1);
const M2 = hexId(2);
const V2_ID = /^[0-9a-f]{32}$/;
/** A JSON story text that references images by id (the way the app does). */
const storyOf = (...ids: string[]) => JSON.stringify({ marker: MARKER, cover: ids[0] ?? null, gallery: ids, note: 'not-an-id' });
const idOf = (r: Pick<CreateResult, 'ids'>, old: string) => { const n = r.ids.get(old); if (!n) throw new Error(`no new id for ${old}`); return n; };

describe('SN-015 blob format and binding', () => {
  it('creates a v2 envelope with fresh random ids in the envelope and sealed blobs aside', async () => {
    const r = await createVault(meta, storyOf(M1, M2), [img(M1, 1, 5000), img(M2, 2, 5000)], PW, true);
    const n1 = idOf(r, M1), n2 = idOf(r, M2);
    expect(r.envelope.version).toBe(2);
    expect(r.envelope.media).toEqual([n1, n2]);
    for (const n of r.envelope.media) { expect(n).toMatch(V2_ID); expect([M1, M2]).not.toContain(n); }
    expect([...r.blobs.keys()]).toEqual([n1, n2]);
    expect(JSON.parse(r.storyText)).toEqual({ marker: MARKER, cover: n1, gallery: [n1, n2], note: 'not-an-id' });
    const text = serializeEnvelope(r.envelope);
    expect(text.length).toBeLessThan(4000);
    for (const s of [MARKER, IMG_MARKER, PW, r.recoveryKey!, 'image/png', M1, M2]) expect(text).not.toContain(s);
    const blob = nth([...r.blobs.values()], 0);
    expect(new TextDecoder().decode(blob.subarray(0, 4))).toBe('SNM1');
    expect(Buffer.from(blob).includes(Buffer.from(IMG_MARKER))).toBe(false);
    const u = await unlockVault(r.envelope, PW);
    expect(u.version).toBe(2);
    expect(u.storyText).toBe(r.storyText);
    expect([...u.index.keys()]).toEqual([n1, n2]);
    expect(u.index.get(n1)).toEqual({ type: 'image/png', size: png(5000).length });
    const back = await openMediaBlob(u.key, meta.id, n1, nth([...u.index.values()], 0), r.blobs.get(n1)!);
    expect(Array.from(back)).toEqual(Array.from(png(5000, 1)));
    expect((await unlockVault(r.envelope, r.recoveryKey!, 'recovery')).storyText).toBe(r.storyText);
  }, 30000);

  it('never reuses ids: the same images sealed twice get disjoint ids', async () => {
    const a = await createVault(meta, storyOf(M1, M2), [img(M1), img(M2, 2)], PW);
    const b = await createVault(meta, storyOf(M1, M2), [img(M1), img(M2, 2)], PW);
    expect(a.envelope.media.filter((x) => b.envelope.media.includes(x))).toEqual([]);
  }, 30000);

  it('rekeyMedia rewrites only whole-string references and keeps everything else', () => {
    const text = JSON.stringify({ a: M1, b: [M1, { c: M2 }], d: `prefix ${M1}`, e: 7, f: null, g: true, h: { [M1]: 'key stays' } });
    const r = rekeyMedia(text, [img(M1), img(M2)]);
    const n1 = r.ids.get(M1)!, n2 = r.ids.get(M2)!;
    expect(JSON.parse(r.text)).toEqual({ a: n1, b: [n1, { c: n2 }], d: `prefix ${M1}`, e: 7, f: null, g: true, h: { [M1]: 'key stays' } });
    expect(r.media.map((m) => m.id)).toEqual([n1, n2]);
    expect(rekeyMedia('not json', [])).toEqual({ text: 'not json', media: [], ids: new Map() });
    expect(() => rekeyMedia('not json', [img(M1)])).toThrow(VaultError);
    expect(() => rekeyMedia('{}', [img(M1), img(M1)])).toThrow(VaultError);
  });

  it('a blob fails when moved to another story or id, retyped, truncated or flipped', async () => {
    const r = await createVault(meta, storyOf(M1, M2), [img(M1, 1), img(M2, 2)], PW);
    const n1 = idOf(r, M1), n2 = idOf(r, M2);
    const other = await createVault({ ...meta, id: 'story_2' }, storyOf(M1), [img(M1, 1)], PW);
    const m = { type: 'image/png', size: png(40).length };
    const blob1 = r.blobs.get(n1)!;
    const blob2 = r.blobs.get(n2)!;
    expect(await code(openMediaBlob(r.key, meta.id, n1, m, blob1))).toBe('ok');
    expect(await code(openMediaBlob(r.key, meta.id, n1, m, blob2))).toBe('corrupt'); // swapped within a story
    expect(await code(openMediaBlob(r.key, meta.id, n2, m, blob1))).toBe('corrupt'); // wrong media id
    expect(await code(openMediaBlob(r.key, 'story_2', n1, m, blob1))).toBe('corrupt'); // wrong story id
    expect(await code(openMediaBlob(other.key, 'story_2', n1, m, blob1))).toBe('corrupt'); // other story, other key
    expect(await code(openMediaBlob(r.key, meta.id, n1, { ...m, type: 'image/jpeg' }, blob1))).toBe('corrupt');
    expect(await code(openMediaBlob(r.key, meta.id, n1, { ...m, size: m.size + 1 }, blob1))).toBe('corrupt');
    expect(await code(openMediaBlob(r.key, meta.id, n1, m, blob1.subarray(0, blob1.length - 1)))).toBe('corrupt');
    expect(await code(openMediaBlob(r.key, meta.id, n1, m, blob1.subarray(0, 20)))).toBe('corrupt');
    expect(await code(openMediaBlob(r.key, meta.id, n1, m, new Uint8Array(0)))).toBe('corrupt');
    for (const at of [0, 5, 16, blob1.length - 1]) {
      const bad = blob1.slice();
      bad[at] = (bad[at] ?? 0) ^ 1;
      expect(await code(openMediaBlob(r.key, meta.id, n1, m, bad)), `flip ${at}`).toBe('corrupt');
    }
  }, 30000);

  it('reseal moves a blob to a new story id and key', async () => {
    const r = await createVault(meta, storyOf(M1), [img(M1, 3)], PW);
    const n1 = idOf(r, M1);
    const t = await createVault({ ...meta, id: 'story_9' }, 'y', [], PW);
    const m = { type: 'image/png', size: png(40).length };
    const moved = await resealMediaBlob(r.key, meta.id, t.key, 'story_9', n1, m, r.blobs.get(n1)!);
    expect(Array.from(await openMediaBlob(t.key, 'story_9', n1, m, moved))).toEqual(Array.from(png(40, 3)));
    expect(await code(openMediaBlob(r.key, meta.id, n1, m, moved))).toBe('corrupt');
  }, 30000);

  it('refuses images whose bytes are not the declared image type, bad ids and non-32-hex v2 ids', async () => {
    const r = await createVault(meta, 'x', [], PW);
    expect(await code(sealMediaBlob(r.key, meta.id, { id: M1, type: 'image/png', bytes: new Uint8Array(40) }))).toBe('invalid-media');
    expect(await code(sealMediaBlob(r.key, meta.id, { id: 'NOT-HEX', type: 'image/png', bytes: png() }))).toBe('invalid-media');
    for (const id of ['a'.repeat(16), 'a'.repeat(31), 'a'.repeat(33), 'a'.repeat(64), 'A'.repeat(32)]) {
      expect(await code(sealMediaBlob(r.key, meta.id, { id, type: 'image/png', bytes: png() })), id).toBe('invalid-media');
    }
    expect(await code(createVault(meta, '{}', [img(M1), img(M1)], PW))).toBe('invalid-media');
    expect(await code(createVault(meta, 'not json', [img(M1)], PW))).toBe('invalid-input');
  }, 30000);
});

describe('SN-015 index and envelope media list', () => {
  it('index keys must equal envelope.media exactly', async () => {
    const r = await createVault(meta, storyOf(M1, M2), [img(M1), img(M2)], PW);
    const [n1, n2] = r.envelope.media as [string, string];
    const drop = clone(r.envelope);
    drop.media = [n1];
    expect(await code(unlockVault(drop, PW))).toBe('corrupt');
    const add = clone(r.envelope);
    add.media = [n1, n2, hexId(3)];
    expect(await code(unlockVault(add, PW))).toBe('corrupt');
    const reorder = clone(r.envelope);
    reorder.media = [n2, n1];
    expect(await code(unlockVault(reorder, PW))).toBe('ok');
  }, 30000);

  it('hostile v2 envelopes are rejected by the parser, including ids that are not 32 hex digits', async () => {
    const r = await createVault(meta, storyOf(M1), [img(M1)], PW);
    const n1 = idOf(r, M1);
    const bad = (f: (e: Record<string, unknown>) => void) => { const e = clone(r.envelope) as unknown as Record<string, unknown>; f(e); return parseEnvelope(JSON.stringify(e)).ok; };
    expect(parseEnvelope(serializeEnvelope(r.envelope)).ok).toBe(true);
    expect(bad((e) => { e.media = [n1, n1]; })).toBe(false);
    expect(bad((e) => { e.media = ['../evil']; })).toBe(false);
    expect(bad((e) => { e.media = [1]; })).toBe(false);
    expect(bad((e) => { e.media = 'x'; })).toBe(false);
    for (const id of ['a'.repeat(16), 'a'.repeat(40), 'a'.repeat(64), 'A'.repeat(32)]) expect(bad((e) => { e.media = [id]; }), id).toBe(false);
    expect(bad((e) => { delete e.media; })).toBe(false);
    expect(bad((e) => { e.extra = 1; })).toBe(false);
    expect(bad((e) => { e.version = 3; })).toBe(false);
    expect(bad((e) => { (e.parts as Record<string, unknown>).media = { iv: 'x', ct: 'y', rev: 'z' }; })).toBe(false);
    expect(bad((e) => { e.media = Array.from({ length: 2049 }, (_, i) => hexId(i)); })).toBe(false);
    expect(serializeEnvelope(r.envelope).length).toBeLessThan(MAX_ENVELOPE_V2_BYTES);
  }, 30000);

  it('story, metadata and wraps stay authenticated in v2', async () => {
    const r = await createVault(meta, storyOf(M1), [img(M1)], PW, true);
    const other = await createVault({ ...meta, id: 'story_2' }, 'y', [], PW, true);
    const muts: Record<string, (e: VaultEnvelopeV2) => void> = {
      title: (e) => { e.story.title = 'Evil'; },
      updatedAt: (e) => { e.story.updatedAt += 1; },
      id: (e) => { e.story.id = 'story_2'; },
      ct: (e) => { const b = b64decode(e.parts.story.ct)!; b[0] = (b[0] ?? 0) ^ 1; e.parts.story.ct = b64encode(b); },
      swap: (e) => { e.parts.story = other.envelope.parts.story; },
    };
    for (const [name, f] of Object.entries(muts)) {
      const e = clone(r.envelope);
      f(e);
      expect(['corrupt', 'wrong-recovery-key'], name).toContain(await code(unlockVault(e, r.recoveryKey!, 'recovery')));
    }
  }, 60000);
});

describe('SN-015 update, password and migration', () => {
  it('updateVault keeps the index unless a new one is supplied; arrays are rejected', async () => {
    const r = await createVault(meta, storyOf(M1), [img(M1)], PW);
    const u = await updateVault(r.envelope, r.key, { ...meta, updatedAt: 3000 }, 'v2');
    expect(u.media).toEqual(r.envelope.media);
    expect(u.parts.story.ct).not.toBe(r.envelope.parts.story.ct);
    const idx: MediaIndex = new Map([[M2, { type: 'image/png', size: 48 }]]);
    const w = await updateVault(u, r.key, { ...meta, updatedAt: 4000 }, 'v3', idx);
    expect(w.media).toEqual([M2]);
    expect((await openVaultWithKey(w, r.key)).storyText).toBe('v3');
    expect(await code(updateVault(u, r.key, { ...meta, updatedAt: 5000 }, 'x', [img(M1)]))).toBe('invalid-input');
    expect(await code(updateVault(u, r.key, { ...meta, id: 'other' }, 'x'))).toBe('invalid-input');
    expect(await code(updateVault(u, r.key, { ...meta, updatedAt: 6000 }, 'x', new Map([['zz', { type: 'image/png', size: 1 }]])))).toBe('invalid-media');
    expect(await code(updateVault(u, r.key, { ...meta, updatedAt: 6000 }, 'x', new Map([['a'.repeat(64), { type: 'image/png', size: 48 }]])))).toBe('invalid-media');
    const wrong = (await createVault({ ...meta, id: 'z' }, '', [], PW)).key;
    expect(await code(updateVault(u, wrong, { ...meta, updatedAt: 7000 }, 'x'))).toBe('corrupt');
  }, 60000);

  it('changePassword on v2 keeps media, the index and the recovery wrap', async () => {
    const r = await createVault(meta, storyOf(M1), [img(M1)], PW, true);
    const n1 = idOf(r, M1);
    const n = await changePassword(r.envelope, PW, PW2);
    expect(n.version).toBe(2);
    expect(n.media).toEqual(r.envelope.media);
    expect(n.wraps.find((w) => w.kind === 'recovery')).toEqual(r.envelope.wraps[1]);
    expect(await code(unlockVault(n, PW))).toBe('wrong-password');
    const u = await unlockVault(n, PW2);
    expect(await code(openMediaBlob(u.key, meta.id, n1, nth([...u.index.values()], 0), r.blobs.get(n1)!))).toBe('ok');
    expect((await unlockVault(n, r.recoveryKey!, 'recovery')).storyText).toBe(r.storyText);
  }, 90000);

  it('converts v1 to v2 under the same key with fresh ids, keeping password and recovery wraps and every image', async () => {
    const legacy = 'b'.repeat(40);
    const v1 = await createVaultV1(meta, storyOf(M1, legacy), [img(M1, 1), img(legacy, 2)], PW, true);
    const c = await convertToV2(v1.envelope, PW);
    const n1 = idOf(c, M1), nb = idOf(c, legacy);
    expect(c.envelope.version).toBe(2);
    expect(c.envelope.story.updatedAt).toBeGreaterThan(v1.envelope.story.updatedAt);
    expect(c.envelope.story.createdAt).toBe(v1.envelope.story.createdAt);
    expect(c.envelope.wraps).toEqual(v1.envelope.wraps);
    expect(c.envelope.media).toEqual([n1, nb]);
    expect(JSON.parse(c.storyText)).toEqual({ marker: MARKER, cover: n1, gallery: [n1, nb], note: 'not-an-id' });
    expect(c.media.map((m) => m.id)).toEqual([n1, nb]);
    const pw = await unlockVault(c.envelope, PW);
    const rec = await unlockVault(c.envelope, v1.recoveryKey!, 'recovery');
    for (const u of [pw, rec]) {
      expect(u.storyText).toBe(c.storyText);
      const m = u.index.get(nb)!;
      expect(Array.from(await openMediaBlob(u.key, meta.id, nb, m, c.blobs.get(nb)!))).toEqual(Array.from(png(40, 2)));
    }
    // the v1 copy is untouched and still opens
    expect((await unlockVault(v1.envelope, PW)).media).toHaveLength(2);
    expect(await code(convertToV2(c.envelope, PW))).toBe('invalid-input');
    expect(await code(convertToV2(v1.envelope, 'wrong password!!'))).toBe('wrong-password');
  }, 90000);

  it('a v1 image whose id is the SHA-256 of its bytes gets a new id that is not derived from the content', async () => {
    const items = [img('', 5), img('', 6), img('', 7)].map((m) => ({ ...m, id: createHash('sha256').update(m.bytes).digest('hex') }));
    const shas = items.map((m) => m.id);
    const v1 = await createVaultV1(meta, storyOf(...shas), items, PW);
    const c = await convertToV2(v1.envelope, PW);
    expect(c.envelope.media).toHaveLength(3);
    for (const n of c.envelope.media) { expect(n).toMatch(V2_ID); expect(shas.some((s) => s.includes(n) || n.includes(s.slice(0, 32)))).toBe(false); }
    const text = serializeEnvelope(c.envelope);
    for (const s of shas) { expect(text).not.toContain(s); expect(c.storyText).not.toContain(s); }
    const u = await unlockVault(c.envelope, PW);
    const story = JSON.parse(u.storyText) as { gallery: string[] };
    expect(story.gallery).toEqual(shas.map((s) => idOf(c, s)));
    for (const [i, n] of story.gallery.entries()) {
      const bytes = await openMediaBlob(u.key, meta.id, n, u.index.get(n)!, c.blobs.get(n)!);
      expect(createHash('sha256').update(bytes).digest('hex')).toBe(shas[i]);
    }
  }, 90000);

  it('changePassword still works on a v1 vault and the result converts', async () => {
    const v1 = await createVaultV1(meta, storyOf(M1), [img(M1)], PW, true);
    const n = await changePassword(v1.envelope, PW, PW2);
    expect(n.version).toBe(1);
    const c = await convertToV2(n, PW2);
    expect((await unlockVault(c.envelope, v1.recoveryKey!, 'recovery')).storyText).toBe(c.storyText);
  }, 90000);
});

describe('SN-015 media-less envelope (SN-014 call shapes)', () => {
  it('create, update, parse and unlock round trip without media', async () => {
    const m = { id: 'extra-prompt', title: 'Extra prompt', createdAt: 10, updatedAt: 10 };
    const r = await createVault(m, 'secret prompt', [], PW);
    expect(r.envelope.media).toEqual([]);
    expect(r.storyText).toBe('secret prompt');
    const u = await updateVault(r.envelope, r.key, { ...m, updatedAt: 20 }, 'secret prompt 2');
    const parsed = parseEnvelope(serializeEnvelope(u));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const o = await unlockVault(parsed.envelope, PW);
    expect(o.storyText).toBe('secret prompt 2');
    expect(o.story.updatedAt).toBe(20);
    expect(serializeEnvelope(u)).not.toContain('secret prompt');
  }, 30000);

  it('v2 vaults accept large multi-megabyte story text (>5 MB) without hitting the legacy v1 4 MB cap', async () => {
    const bigStory = JSON.stringify({ prose: 'A'.repeat(5 * 1024 * 1024) });
    const r = await createVault(meta, bigStory, [], PW);
    const serialized = serializeEnvelope(r.envelope);
    expect(serialized.length).toBeLessThan(MAX_ENVELOPE_V2_BYTES);
    const parsed = parseEnvelope(serialized);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const opened = await unlockVault(parsed.envelope, PW);
    expect(opened.storyText.length).toBe(bigStory.length);
  }, 30000);
});

describe('SN-015 bundles', () => {
  it('serializes and parses a bundle; hostile bundles are rejected', async () => {
    const r = await createVault(meta, storyOf(M1, M2), [img(M1), img(M2, 2)], PW);
    const [n1, n2] = r.envelope.media as [string, string];
    const text = serializeBundle(r.envelope, r.blobs);
    expect(isEnvelopeText(text)).toBe(true);
    expect(text).not.toContain(IMG_MARKER);
    const p = parseBundle(text);
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect([...p.bundle.media.keys()].sort()).toEqual([n1, n2].sort());
    expect(Array.from(p.bundle.media.get(n1)!)).toEqual(Array.from(r.blobs.get(n1)!));
    expect(parseEnvelope(text).ok).toBe(false); // a bundle is not a bare envelope
    const j = JSON.parse(text) as { media: Record<string, string>; envelope: unknown; version: number };
    const missing = { ...j, media: { [n1]: nth(Object.values(j.media), 0) } };
    expect(parseBundle(JSON.stringify(missing)).ok).toBe(false);
    const extra = { ...j, media: { ...j.media, [hexId(9)]: nth(Object.values(j.media), 0) } };
    expect(parseBundle(JSON.stringify(extra)).ok).toBe(false);
    expect(parseBundle(JSON.stringify({ ...j, version: 3 })).ok).toBe(false);
    expect(parseBundle(JSON.stringify({ ...j, media: { [n1]: 'AAAA', [n2]: 'AAAA' } })).ok).toBe(false);
    expect(parseBundle('not json').ok).toBe(false);
  }, 30000);
});
