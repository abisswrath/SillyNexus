import { describe, expect, it } from 'vitest';
import { collectMediaRefs, hydrateStory, parseSave, serializeSave, SAVE_VERSION } from '../src/core/storage.ts';
import { createVault, generateRecoveryKey, unlockVault } from '../src/core/vaultCrypto.ts';
import { MEDIA_A, MEDIA_B, MEDIA_C, PASSWORD, richStory } from './sn008-vault-fixtures.ts';

describe('hydrateStory', () => {
  it('preserves every id and structure of a rich story', () => {
    const raw = richStory();
    const s = hydrateStory(JSON.parse(JSON.stringify(raw)))!;
    expect(s).not.toBeNull();
    // The fixture omits fields the normalizer defaults; every identifier must survive untouched.
    expect(s.id).toBe(raw.id);
    expect(s.cast.map((c) => c.id)).toEqual(raw.cast.map((c) => c.id));
    expect(s.turns.map((t) => t.id)).toEqual(raw.turns.map((t) => t.id));
    expect(s.codex.map((x) => x.id)).toEqual(raw.codex.map((x) => x.id));
    expect(s.chapters.map((c) => c.id)).toEqual(raw.chapters.map((c) => c.id));
    expect(s.turns.every((t) => t.snapshot !== null || t.kind === 'opening')).toBe(true);
    expect(s.turns.at(-1)!.swipes).toHaveLength(2);
    // A stored (already normalized) story round-trips exactly.
    expect(hydrateStory(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it('rejects stories without a stored id or timestamps', () => {
    const s = JSON.parse(JSON.stringify(richStory())) as Record<string, unknown>;
    expect(hydrateStory({ ...s, id: '' })).toBeNull();
    expect(hydrateStory({ ...s, updatedAt: 'x' })).toBeNull();
    expect(hydrateStory(null)).toBeNull();
  });

  it('import normalization still regenerates ids', () => {
    const s = richStory();
    const r = parseSave(serializeSave([s], []));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.stories[0]!.id).not.toBe(s.id);
    expect(r.stories[0]!.cast[0]!.id).not.toBe(s.cast[0]!.id);
    expect(SAVE_VERSION).toBeGreaterThan(0);
  });

  it('collects media references from every string, snapshots included', () => {
    const s = richStory();
    s.turns[1]!.snapshot!.cast[1]!.portrait = 'abcdef0123456789abcdef0123456789';
    const refs = collectMediaRefs(s);
    expect([...refs].sort()).toEqual([MEDIA_A, MEDIA_B, MEDIA_C, 'abcdef0123456789abcdef0123456789'].sort());
  });
});

describe('batch recovery key', () => {
  it('one caller-supplied key unlocks several vaults without being returned', async () => {
    const rk = generateRecoveryKey();
    const meta = (id: string) => ({ id, title: 't', createdAt: 1, updatedAt: 2 });
    const a = await createVault(meta('a'), '{"a":1}', [], PASSWORD, rk.raw);
    const b = await createVault(meta('b'), '{"b":1}', [], PASSWORD, rk.raw);
    expect(a.recoveryKey).toBeUndefined();
    expect(b.recoveryKey).toBeUndefined();
    const ua = await unlockVault(a.envelope, rk.text, 'recovery');
    const ub = await unlockVault(b.envelope, rk.text, 'recovery');
    expect(ua.storyText).toBe('{"a":1}');
    expect(ub.storyText).toBe('{"b":1}');
    await expect(createVault(meta('c'), '{}', [], PASSWORD, new Uint8Array(5))).rejects.toMatchObject({ code: 'invalid-input' });
  }, 60_000);
});
