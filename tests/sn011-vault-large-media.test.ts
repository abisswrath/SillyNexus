import { describe, expect, it, vi } from 'vitest';
import { createVaultV1, unlockVault, updateVault } from '../src/core/vaultCrypto.ts';
import { assertEnvelope, b64decode, b64encode, b64length, parseEnvelope, serializeEnvelope } from '../src/core/vaultEnvelope.ts';
import type { VaultMediaItem } from '../src/core/vaultEnvelope.ts';

const PW = 'synthetic large media password';
const meta = { id: 'story_big', title: 'Synthetic', createdAt: 1000, updatedAt: 2000 };
function pseudoRandom(n: number, seed: number): Uint8Array {
  const b = new Uint8Array(n);
  let x = seed >>> 0 || 1;
  for (let i = 0; i < n; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; b[i] = x & 255; }
  return b;
}
function image(id: string, size: number, seed: number): VaultMediaItem {
  const bytes = pseudoRandom(size, seed);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { id, type: 'image/png', bytes };
}

describe('SN-011 canonical base64 without regex backtracking', () => {
  it('round-trips every small length and matches the platform encoder', () => {
    for (let n = 0; n < 70; n++) {
      const b = pseudoRandom(n, n + 7);
      const s = b64encode(b);
      expect(s).toBe(Buffer.from(b).toString('base64'));
      expect(b64length(s)).toBe(n);
      expect(Buffer.from(b64decode(s)!).equals(Buffer.from(b))).toBe(true);
    }
  });

  it('still rejects non-canonical text', () => {
    for (const bad of ['QR==', 'QUJ=', 'QQ', 'QQ=', 'Q===', '====', 'QQ==QQ==', 'QU I=', 'QUI=\n', 'QUJD-A==', 'QUJD_A==', 'QUJDé===', 'QUJD\u0141A==']) {
      expect(b64length(bad), bad).toBeNull();
      expect(b64decode(bad), bad).toBeNull();
    }
    expect(b64decode('')).toEqual(new Uint8Array(0));
    expect(Array.from(b64decode('QQ==')!)).toEqual([0x41]);
    expect(Array.from(b64decode('QUI=')!)).toEqual([0x41, 0x42]);
  });

  it('validates and decodes a 40 MB base64 string (the regex threw RangeError above about 8 MB)', () => {
    const bytes = pseudoRandom(30 * 1024 * 1024 + 2, 99);
    const s = Buffer.from(bytes).toString('base64');
    expect(b64length(s)).toBe(bytes.length);
    const back = b64decode(s)!;
    expect(back.length).toBe(bytes.length);
    expect(Buffer.from(back).equals(Buffer.from(bytes))).toBe(true);
  });

  it('the portable decoder agrees when Uint8Array.fromBase64 is unavailable', async () => {
    const native = (Uint8Array as unknown as { fromBase64?: unknown }).fromBase64;
    delete (Uint8Array as unknown as { fromBase64?: unknown }).fromBase64;
    try {
      vi.resetModules();
      const m = await import('../src/core/vaultEnvelope.ts');
      for (let n = 0; n < 40; n++) {
        const b = pseudoRandom(n, n + 3);
        expect(Buffer.from(m.b64decode(b64encode(b))!).equals(Buffer.from(b))).toBe(true);
      }
      const big = pseudoRandom(9 * 1024 * 1024 + 1, 5);
      expect(Buffer.from(m.b64decode(Buffer.from(big).toString('base64'))!).equals(Buffer.from(big))).toBe(true);
      expect(m.b64decode('QR==')).toBeNull();
    } finally {
      if (native) (Uint8Array as unknown as { fromBase64?: unknown }).fromBase64 = native;
      vi.resetModules();
    }
  });
});

describe('SN-011 envelopes with large media', () => {
  it('seals, serializes, parses, updates and unlocks a v1 story with 24 MB of images', async () => {
    const media = [image('a'.repeat(32), 8 * 1024 * 1024, 1), image('b'.repeat(32), 8 * 1024 * 1024, 2), image('c'.repeat(32), 8 * 1024 * 1024 - 64, 3)];
    const { envelope, key } = await createVaultV1(meta, '{"synthetic":true}', media, PW);
    const text = serializeEnvelope(envelope);
    const parsed = parseEnvelope(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const next = await updateVault(parsed.envelope, key, { ...meta, updatedAt: 3000 }, '{"synthetic":2}');
    expect(() => assertEnvelope(JSON.parse(serializeEnvelope(next)))).not.toThrow();
    const opened = await unlockVault(next, PW);
    expect(opened.storyText).toBe('{"synthetic":2}');
    expect(opened.media.map((m) => m.bytes.length)).toEqual(media.map((m) => m.bytes.length));
    expect(Buffer.from(opened.media[2]!.bytes).equals(Buffer.from(media[2]!.bytes))).toBe(true);
  }, 60_000);
});
