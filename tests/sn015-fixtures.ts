import type { VaultMediaItem } from '../src/core/vaultEnvelope.ts';

export const PW = 'correct horse battery staple';
export const PW2 = 'another synthetic passphrase';
export const MARKER = 'SN015-PLAINTEXT-MARKER-ƒ9';
export const IMG_MARKER = 'SN015-IMAGE-BYTES-MARKER';
export const meta = { id: 'story_1', title: 'Title', createdAt: 1000, updatedAt: 2000 };

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A synthetic PNG-signature image of `n` payload bytes whose payload repeats `fill`. */
export const png = (n = 40, fill = 1): Uint8Array => {
  const out = new Uint8Array(PNG_SIG.length + n);
  out.set(PNG_SIG, 0);
  out.fill(fill, PNG_SIG.length);
  const m = new TextEncoder().encode(IMG_MARKER);
  if (n >= m.length) out.set(m, PNG_SIG.length);
  return out;
};

export const img = (id: string, fill = 1, n = 40): VaultMediaItem => ({ id, type: 'image/png', bytes: png(n, fill) });
export const hexId = (i: number): string => i.toString(16).padStart(32, '0');
export const nth = <T>(a: readonly T[], i: number): T => {
  const v = a[i];
  if (v === undefined) throw new Error(`fixture index ${i} missing`);
  return v;
};

export const V2_MEDIA_ID = /^[0-9a-f]{32}$/;

/**
 * Images get fresh random ids when they enter a v2 story. Walks `expected` (written with the original ids) beside
 * `actual` and returns `expected` with each original id replaced by the id found at the same place in `actual`,
 * plus that mapping. Throws when the mapping is inconsistent, not one-to-one, reuses an old id or is not 32 hex.
 */
export function remapIds<T>(actual: unknown, expected: T, oldIds: Iterable<string>): { value: T; ids: Map<string, string> } {
  const old = new Set(oldIds);
  const ids = new Map<string, string>();
  const used = new Set<string>();
  const walk = (a: unknown, e: unknown): unknown => {
    if (typeof e === 'string' && old.has(e)) {
      if (typeof a !== 'string') return e;
      const prev = ids.get(e);
      if (prev !== undefined) { if (prev !== a) throw new Error(`id ${e} mapped to both ${prev} and ${a}`); return a; }
      if (!V2_MEDIA_ID.test(a) || old.has(a) || used.has(a)) throw new Error(`id ${e} was not given a fresh id (got ${a})`);
      ids.set(e, a); used.add(a);
      return a;
    }
    if (Array.isArray(e)) return e.map((x, i) => walk(Array.isArray(a) ? a[i] : undefined, x));
    if (e && typeof e === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(e)) out[k] = walk(a && typeof a === 'object' ? (a as Record<string, unknown>)[k] : undefined, v);
      return out;
    }
    return e;
  };
  return { value: walk(actual, expected) as T, ids };
}
