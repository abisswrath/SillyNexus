import { describe, expect, it } from 'vitest';
import { takeSnapshot } from '../src/core/factory.ts';
import { createSheet, defaultMechanics, executeCalls, functionsOn, mechanicsOn, parseMechanics, rollDice } from '../src/core/mechanics/index.ts';
import { hydrateStory, LIBRARY_KEY, loadLibrary, parseSave, parseStory, SAVE_FORMAT, SAVE_VERSION, serializeSave, SNAPSHOT_KEEP } from '../src/core/storage.ts';
import type { Mechanics, MechReceipt, Snapshot, Swipe, ToolCall } from '../src/core/types.ts';
import { createVault, unlockVault } from '../src/core/vaultCrypto.ts';

const base = {
  id: 's_synthetic', title: 'Harbor fixture', createdAt: 1, updatedAt: 2,
  cast: [{ id: 'c_mira', name: 'Mira', isPlayer: true, present: true }, { id: 'c_neri', name: 'Neri' }],
  turns: [{ id: 't_harbor', input: 'Visit the harbor.', narration: 'The harbor is open.', createdAt: 2 }],
};
const env = { rng: () => 1 };
const call = (name: string, a: unknown, id = 'provider-id'): ToolCall =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(a) } });
const buy = (sheet: string, from: string) => ({ ops: [{ op: 'buy', sheet, from, name: 'Bell', qty: 1, price: 2 }] });
const run = (m: Mechanics, calls: ToolCall[], receipts: MechReceipt[] = [], round = 1) =>
  executeCalls(m, calls, { ...env, round, receipts, settings: m.settings, cast: base.cast.map((c) => ({ ...c, isPlayer: c.isPlayer === true })) });
const swipe = (narration: string, after: Snapshot, receipts: MechReceipt[]): Swipe => ({
  narration, after, receipts, rounds: [], reasoning: null, toolEvents: [], exchange: [], usage: null, model: null, createdAt: 2, guidance: '',
});
const accounting = { catalogueChars: 100, sheetsChars: 75, resultsChars: 24, omittedSheets: 0, calls: 2 };
const saved = (raw: unknown) => JSON.stringify({ format: SAVE_FORMAT, version: SAVE_VERSION, stories: [raw] });

/** Everything, including vault plaintext, is created in memory from these synthetic inputs. */
function fixture() {
  const s = hydrateStory(base)!, t = s.turns[0]!, m = defaultMechanics();
  Object.assign(m.settings, { enabled: true, functions: true, journal: true, rules: 'Bells cost two coins.', target: 'atMost' });
  const hero = createSheet(m, { name: 'Mira', aliases: ['Pilot'], kind: 'protagonist', stats: [{ name: 'Gold', value: 7 }] }, s.cast, env);
  if (typeof hero === 'string') throw Error(hero);
  s.mechanics = hero;
  const pre = takeSnapshot(s), roll = rollDice({ check: 'Player tide check', notation: '2d6kl1-1', target: 4, sheetId: hero.sheets[0]!.id }, m.settings, () => 3);
  if (typeof roll === 'string') throw Error(roll);
  const start = run(hero, [
    call('create_sheet', { name: 'Bell keeper', aliases: ['Keeper'], kind: 'npc', cast: 'c_neri', items: [{ name: 'Bell', qty: 3, notes: 'Blue cord' }] }),
    call('create_sheet', { name: 'Temporary moth', kind: 'creature' }),
  ]);
  const [pilot, keeper, moth] = start.mechanics.sheets.map((v) => v.id);
  const purchase = call('edit_sheets', buy(pilot!, keeper!));
  const end = run(start.mechanics, [
    purchase,
    call('roll_dice', { sheet: moth, notation: '2d6kh1+2', target: 7, check: 'Moth flight' }),
    call('edit_sheets', { ops: [{ sheet: moth, op: 'delete' }] }),
    call('update_journal', { situation: 'Low tide', quests: [{ title: 'Ring the bell', status: 'active' }] }),
    purchase,
    call('provider_invented_a_tool', { nope: true }),
  ], start.receipts, 2);
  const receipts = [...start.receipts, ...end.receipts];
  if (receipts.filter((r) => !r.ok).map((r) => r.code).join(',') !== 'duplicate,unknown_function') throw Error('Bad synthetic fixture');
  s.mechanics = end.mechanics;
  t.snapshot = pre; t.playerRolls = [roll]; t.receipts = receipts; t.swipeIndex = 1;
  t.swipes = [swipe('An untouched version.', pre, []), swipe(t.narration, takeSnapshot(s), structuredClone(receipts))];
  t.rounds = [{ usage: null, finishReason: 'tool_calls', mechanics: accounting }];
  t.swipes[1]!.rounds = structuredClone(t.rounds);
  s.chapters = [{ id: 'ch_harbor', title: 'Harbor', summary: 'The bell was bought.', fromTurn: 0, toTurn: 1, frozenAt: 3,
    provenance: [{ turnId: t.id, version: 1, applied: 6, rejected: 2 }] }];
  return s;
}

describe('SN-034 persistence and identity', () => {
  it('saves and reopens every mechanics field, audit byte, cast link, pre-state and alternative', () => {
    const s = fixture(), text = serializeSave([s]), raw = JSON.parse(text).stories[0], reopened = hydrateStory(raw)!;
    expect(raw.mechanics).toEqual(s.mechanics);
    expect(reopened.mechanics).toEqual(s.mechanics);
    const t = reopened.turns[0]!, source = s.turns[0]!;
    expect(t.id).toBe(source.id); expect(t.playerRolls).toEqual(source.playerRolls); expect(t.receipts).toEqual(source.receipts);
    expect(t.snapshot?.mechanics).toEqual(source.snapshot!.mechanics);
    expect(t.swipes!.map((sw) => [sw.receipts, sw.after?.mechanics])).toEqual(source.swipes!.map((sw) => [sw.receipts, sw.after?.mechanics]));
    expect(t.rounds[0]?.mechanics).toEqual(accounting); expect(t.swipes![1]!.rounds[0]?.mechanics).toEqual(accounting);
    expect(reopened.chapters[0]!.provenance).toEqual(s.chapters[0]!.provenance);
    expect(hydrateStory(JSON.parse(JSON.stringify(reopened)))).toEqual(reopened);
  });
  it('snapshots are independent and an untouched story gains no mechanics fields', () => {
    const s = fixture(), snapshot = takeSnapshot(s);
    s.mechanics!.sheets[0]!.stats[0]!.value = 999;
    s.mechanics!.journal!.quests[0]!.status = 'done';
    expect(snapshot.mechanics!.sheets[0]!.stats[0]!.value).toBe(5);
    expect(snapshot.mechanics!.journal!.quests[0]!.status).toBe('active');
    expect(takeSnapshot(hydrateStory(base)!)).not.toHaveProperty('mechanics');
    const nullSnapshot = hydrateStory({ ...base, turns: [{ ...base.turns[0], snapshot: { mechanics: null } }] })!;
    expect(nullSnapshot.turns[0]!.snapshot).toHaveProperty('mechanics', null);
  });
  it('imports all versions through one id memo, including a deleted sheet visible only in receipts', () => {
    const original = fixture(), s0 = original.turns[0]!, source = original.mechanics!;
    const parsed = parseSave(serializeSave([original])); if (!parsed.ok) throw Error(parsed.reason);
    const s = parsed.stories[0]!, t = s.turns[0]!, hero = s.mechanics!.sheets[0]!, seller = s.mechanics!.sheets[1]!;
    expect(hero.id).not.toBe(source.sheets[0]!.id); expect(seller.id).not.toBe(source.sheets[1]!.id);
    expect(s.cast[0]!.id).not.toBe('c_mira'); expect(hero.castId).toBe(s.cast[0]!.id); expect(seller.castId).toBe(s.cast[1]!.id);
    for (const snap of [t.snapshot, ...t.swipes!.map((sw) => sw.after)]) {
      expect(snap!.mechanics!.sheets[0]!.id).toBe(hero.id);
      expect(snap!.mechanics!.sheets[0]!.castId).toBe(snap!.cast[0]!.id);
    }
    expect(t.snapshot!.mechanics!.sheets).toHaveLength(1);
    expect(t.swipes![1]!.after!.mechanics!.sheets[1]!.id).toBe(seller.id);
    expect(t.playerRolls![0]!.sheetId).toBe(hero.id);
    expect(s.chapters[0]!.provenance).toEqual([{ turnId: t.id, version: 1, applied: 6, rejected: 2 }]); expect(t.id).not.toBe(s0.id);
    const r = t.receipts!, old = s0.receipts!;
    expect(r[0]!.changes![0]!.sheetId).toBe(seller.id); expect(r[0]!.key).toContain(s.cast[1]!.id);
    expect(r[2]!.changes!.map((c) => c.sheetId)).toEqual([hero.id, seller.id]);
    expect(r[2]!.key).toContain(hero.id); expect(r[2]!.key).toContain(seller.id);
    const gone = r[1]!.changes![0]!.sheetId;
    expect(gone).not.toBe(old[1]!.changes![0]!.sheetId); expect(s.mechanics!.sheets.some((sh) => sh.id === gone)).toBe(false);
    expect(r[3]!.rolls![0]!.sheetId).toBe(gone); expect(r[4]!.changes![0]).toMatchObject({ sheetId: gone, deleted: true });
    expect(t.swipes![1]!.receipts).toEqual(r); expect(t.swipes![0]!.receipts).toEqual([]);
    expect(r.map(({ args, result, lines, callId, id, duplicateOf }) => [args, result, lines, callId, id, duplicateOf]))
      .toEqual(old.map(({ args, result, lines, callId, id, duplicateOf }) => [args, result, lines, callId, id, duplicateOf]));
    const again = hydrateStory(JSON.parse(JSON.stringify(s)))!;
    const retryPurchase = call('edit_sheets', { ...buy(hero.id, seller.id), reason: 'Different words on Continue.' }, 'different-id');
    const dedupe = run(again.mechanics!, [retryPurchase], again.turns[0]!.receipts!);
    expect(dedupe.receipts[0]).toMatchObject({ code: 'duplicate', duplicateOf: '3' }); expect(dedupe.mechanics).toBe(again.mechanics);
  });
  it('protects the same synthetic mechanics payload inside the existing vault and restores all ids after unlock', async () => {
    const s = fixture(), password = 'Synthetic test passphrase 034', meta = { id: s.id, title: s.title, createdAt: s.createdAt, updatedAt: s.updatedAt };
    const { envelope } = await createVault(meta, JSON.stringify(s), [], password);
    const cipher = JSON.stringify(envelope);
    expect(cipher).not.toContain('Temporary moth'); expect(cipher).not.toContain('Moth flight'); expect(cipher).not.toContain('Ring the bell');
    const { storyText } = await unlockVault(envelope, password);
    const restored = hydrateStory(JSON.parse(storyText))!;
    expect(restored.mechanics).toEqual(s.mechanics); expect(restored.turns[0]!.receipts).toEqual(s.turns[0]!.receipts);
    expect(restored.turns[0]!.playerRolls).toEqual(s.turns[0]!.playerRolls);
  }, 60000);
  it('keeps provided mechanical pre/post-states past the legacy import window without changing older nonmechanical imports', () => {
    const s = fixture(), t = s.turns[0]!;
    const legacy = { id: 't_legacy', narration: 'Legacy.', snapshot: { cast: [] }, swipes: [{ narration: 'Older.', after: { cast: [] } }] };
    const turns = [t, legacy, ...Array.from({ length: SNAPSHOT_KEEP }, (_, i) => ({ id: `t_later${i}`, narration: 'Later.' }))];
    const out = parseStory({ ...s, turns })!, [first, second] = out.turns;
    expect(first!.snapshot?.mechanics?.sheets[0]?.id).toBe(out.mechanics!.sheets[0]!.id);
    expect(first!.swipes![1]!.after?.mechanics?.sheets[1]?.id).toBe(out.mechanics!.sheets[1]!.id);
    expect(second!.snapshot).toBeNull(); expect(second!.swipes![0]!.after).toBeNull();
  });
});

describe('SN-034 storage boundaries and legacy inertness', () => {
  it('validates sheets individually, clamps stored values and strips invalid links and extra fields', () => {
    const m = parseMechanics({ settings: { enabled: 'true', functions: true, target: 'whatever', journal: 1,
      currency: ' ', descriptions: { roll_dice: 'Roll!', other: 'ignored' } },
      sheets: [null, { id: 'unsafe/id', name: 'No' },
        { id: 'sh_squid', kind: 'monster', name: ' Squid ', castId: 'c_neri', unknown: 'discard', aliases: ['SQUID', 'Ink', 'ink'],
          stats: [{ name: 'HP', value: 91, max: 3 }, { name: 'HP', value: 4 }, { name: 'Fins', value: '003' }, { name: 'Broken', value: {} }],
          items: [{ name: 'Broken', qty: -1 }, { name: 'Net', qty: 99999 }], abilities: [{ name: 'Ink', text: 'Hide' }, false] },
        { id: 'sh_squid', kind: 'npc', name: 'Duplicate id' }, { id: 'sh_bee', kind: 'creature', name: 'Bee', castId: 'c_neri' },
        { id: 'sh_ray', kind: 'monster', name: 'Ray', castId: 'c_nonexistent' }, { id: 'sh_invalid', kind: 'bad', name: 'x' }],
      journal: { quests: [null, { id: 'q_sail', title: 'Sail', status: 'bogus' }, { id: 'q_ring', title: 'Ring', status: 'active' }] } }, ['c_neri'])!;
    expect(m.settings).toMatchObject({ enabled: false, journal: false, currency: 'Gold', target: 'atLeast', descriptions: { roll_dice: 'Roll!' } });
    expect(m.sheets.map((s) => [s.id, s.castId])).toEqual([['sh_squid', 'c_neri'], ['sh_bee', null], ['sh_ray', null]]);
    expect(m.sheets[0]).toMatchObject({ name: 'Squid', aliases: ['Ink'], stats: [{ name: 'HP', value: 3, max: 3 }, { name: 'Fins', value: 3 }],
      items: [{ name: 'Net', qty: 10000 }], abilities: [{ name: 'Ink', text: 'Hide' }] });
    expect(m.sheets[0]).not.toHaveProperty('unknown'); expect(m.journal!.quests.map((q) => q.id)).toEqual(['q_ring']);
    expect(parseMechanics(false, [])).toBeUndefined();
  });
  it('drops malformed receipts, dice, round metrics and provenance without dropping their valid siblings', () => {
    const s = fixture(), t = s.turns[0]!, c = s.chapters[0]!, good = t.receipts![2]!, d = t.playerRolls![0]!;
    const malformed = {
      ...s, turns: [{ ...t, receipts: [null, { ...good, tool: 'invented', ok: true }, { ...good, id: 'bad-id' },
        { ...good, changes: [{ sheetId: 7 }] }, { ...good, rolls: [{ ...d, total: 'x' }] }, good, good],
        playerRolls: [null, { ...d, sheetId: '/bad' }, { ...d, faces: [90, 90] }, { ...d, kept: [6] }, { ...d, margin: -200 }, d],
        rounds: [t.rounds[0], { mechanics: { ...accounting, calls: 1.5 } }, { mechanics: { calls: 2 } }] }],
      chapters: [{ ...c, provenance: [null, { turnId: 'a/b', version: 1, applied: 1, rejected: 0 },
        { ...c.provenance![0], rejected: -1 }, { turnId: t.id, version: '1' }, c.provenance![0]] }],
    };
    const out = hydrateStory(malformed)!;
    expect(out.turns[0]!.receipts).toEqual([good]); expect(out.turns[0]!.playerRolls).toEqual([d]);
    expect(out.turns[0]!.rounds.map((r) => r.mechanics)).toEqual([accounting, undefined, undefined]);
    expect(out.chapters[0]!.provenance).toEqual(c.provenance);
  });
  it('keeps all 64 version receipts, even with malformed entries before them, and keeps player rolls separate', () => {
    const s = fixture(), t = s.turns[0]!, read = call('read_sheet', { sheet: 'Pilot' });
    const first = t.receipts!, rest = run(s.mechanics!, Array.from({ length: 64 - first.length }, () => read), first, 3);
    const receipts = [...first, ...rest.receipts], playerRolls = Array.from({ length: 70 }, () => t.playerRolls![0]);
    const out = hydrateStory({ ...s, turns: [{ ...t, receipts: [null, false, ...receipts], playerRolls,
      swipes: [swipe('Full version.', takeSnapshot(s), receipts), swipe('Another full version.', takeSnapshot(s), receipts)] }] })!;
    expect(out.turns[0]!.receipts).toEqual(receipts); expect(out.turns[0]!.receipts!.at(-1)?.id).toBe('64');
    expect(out.turns[0]!.swipes!.map((sw) => sw.receipts?.length)).toEqual([64, 64]); expect(out.turns[0]!.playerRolls).toEqual(playerRolls);
    const continued = run(s.mechanics!, [call('edit_sheets', buy(s.mechanics!.sheets[0]!.id, s.mechanics!.sheets[1]!.id))], out.turns[0]!.receipts!.slice(0, 63));
    expect(continued.receipts[0]).toMatchObject({ id: '64', code: 'duplicate', duplicateOf: '3' });
  });
  it('refuses a 65th valid receipt rather than dropping a successful action on import, vault reload or local migration', () => {
    const s = fixture(), t = s.turns[0]!, sample = t.receipts![2]!;
    const overflow = Array.from({ length: 65 }, (_, i) => ({ ...sample, id: String(i + 1) }));
    const raw = { ...s, turns: [{ ...t, swipes: [swipe('Too many receipts.', takeSnapshot(s), overflow)] }] };
    expect(parseStory(raw)).toBeNull(); expect(hydrateStory(raw)).toBeNull();
    expect(parseSave(saved(raw))).toEqual({ ok: false, reason: expect.stringMatching(/64 mechanics receipts, including extensions/) });
    const disk = new Map<string, string>([[LIBRARY_KEY, saved(raw)]]);
    loadLibrary({ getItem: (k) => disk.get(k) ?? null, setItem: (k, v) => { disk.set(k, v); }, removeItem: (k) => { disk.delete(k); } });
    expect(disk.get(`${LIBRARY_KEY}.corrupt`)).toBe(saved(raw)); expect(hydrateStory(base)).not.toBeNull();
  });
  it('retains the raw wire data even for a rejected oversized call and an unusually long provider id', () => {
    const s = fixture(), t = s.turns[0]!, m = s.mechanics!;
    const calls = [call('read_sheet', { sheet: 'x'.repeat(70000) }), call('edit_sheets', { ops: [{ op: 'set_notes', sheet: 'Pilot', text: 'Docked' }] }, 'i'.repeat(800))];
    t.receipts = run(m, calls).receipts;
    expect(t.receipts.map((r) => r.ok)).toEqual([false, true]);
    expect(hydrateStory(JSON.parse(JSON.stringify(s)))!.turns[0]!.receipts).toEqual(t.receipts);
  });
  it('reopens call_limit and turn_limit receipts for an unknown excess function, but no other unknown-tool receipt', () => {
    const s = fixture(), t = s.turns[0]!, unknown = t.receipts!.find((r) => r.code === 'unknown_function')!;
    const limited = (['call_limit', 'turn_limit'] as const).map((code, i) => ({ ...unknown, id: String(t.receipts!.length + i + 1), round: 3, code }));
    t.receipts = [...t.receipts!, ...limited];
    const out = hydrateStory({ ...JSON.parse(JSON.stringify(s)), turns: [{ ...JSON.parse(JSON.stringify(t)),
      receipts: [...t.receipts, { ...unknown, id: '90', code: 'invalid_arguments' }, { ...limited[0], id: '91', ok: true }] }] })!;
    expect(out.turns[0]!.receipts).toEqual(t.receipts);
    expect(out.turns[0]!.receipts!.slice(-2).map((r) => [r.tool, r.code])).toEqual([['provider_invented_a_tool', 'call_limit'], ['provider_invented_a_tool', 'turn_limit']]);
  });
  it('bounds chapter provenance explicitly rather than silently truncating it', () => {
    const s = fixture(), ch = s.chapters[0]!, source = ch.provenance![0], provenance = Array(10000).fill(source);
    expect(hydrateStory({ ...s, chapters: [{ ...ch, provenance: [null, ...provenance] }] })!.chapters[0]!.provenance).toHaveLength(10000);
    expect(parseSave(saved({ ...s, chapters: [{ ...ch, provenance: [...provenance, source] }] }))).toEqual({
      ok: false, reason: expect.stringMatching(/10000 provenance entries/),
    });
  });
  it('never promotes retired sheets, RPG, legacy tool flags or a malformed mechanics property', () => {
    const retired = { ...base, tools: { enabled: true }, rpg: { enabled: true },
      cast: [{ ...base.cast[0], sheet: { stats: [{ name: 'Old HP', base: 9 }], custom: 'Inert' } }],
      turns: [{ ...base.turns[0], snapshot: { cast: [] }, rounds: [{}], swipes: [{ narration: 'Another version.', after: { cast: [] } }] }],
      chapters: [{ id: 'ch_legacy', title: 'Old chapter', summary: 'Old prose.', fromTurn: 0, toTurn: 1, frozenAt: 2 }] };
    for (const s of [hydrateStory(retired)!, parseStory(retired, 1)!, hydrateStory({ ...retired, mechanics: 1 })!]) {
      expect(s.cast[0]!.sheet.custom).toBe('Inert'); expect(s.rpg?.enabled).toBe(true); expect(s.legacy?.tools).toEqual({ enabled: true });
      expect([mechanicsOn(s), functionsOn(s)]).toEqual([false, false]);
      const { turns: [t], chapters: [ch] } = s;
      for (const block of [s, t!.snapshot, t!.swipes![0]!.after, t!.rounds[0]]) expect(block).not.toHaveProperty('mechanics');
      expect(t).not.toHaveProperty('receipts'); expect(t).not.toHaveProperty('playerRolls'); expect(t!.swipes![0]).not.toHaveProperty('receipts');
      expect(ch).not.toHaveProperty('provenance');
      expect(serializeSave([s])).toBe(serializeSave([hydrateStory(JSON.parse(JSON.stringify(s)))!]));
    }
  });
});
