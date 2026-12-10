import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PROMPTS } from '../src/core/defaults.ts';
import {
  createSheet, defaultMechanics, deleteSheet, executeCalls, functionsOn, linkSheet, mechanicsOn, renderRecord, renderRules,
  renderSheetsBlock, rollDice, setStatus, toolCatalogue, updateSheet, type CallContext, type SheetDraft,
} from '../src/core/mechanics/index.ts';
import type { Mechanics, ToolCall } from '../src/core/types.ts';

// Original, synthetic fixtures. One deterministic face source controls both rolls and freshly minted ids.
const env = { rng: () => 1 };
const cast = [
  { id: 'c_hero', name: 'Iris', isPlayer: true },
  { id: 'c_seller', name: 'Reed', isPlayer: false },
  { id: 'c_fern', name: 'Fern', isPlayer: false },
];
function on(): Mechanics {
  const m = defaultMechanics();
  Object.assign(m.settings, { enabled: true, functions: true });
  return m;
}
function ok(m: Mechanics | string) { if (typeof m === 'string') throw Error(m); return m; }
const add = (m: Mechanics, input: SheetDraft) => ok(createSheet(m, input, cast, env));
function market() {
  return add(add(on(), { name: 'Iris', kind: 'protagonist', aliases: ['Pilot'], stats: [{ name: 'Gold', value: 5 }] }),
    { name: 'Reed', kind: 'npc', aliases: ['Trader'], items: [{ name: 'Rope', qty: 4, notes: 'Braided', equipped: true }] });
}
const call = (name: string, a: unknown, id = 'provider-call'): ToolCall =>
  ({ id, type: 'function', function: { name, arguments: JSON.stringify(a) } });
const run = (m: Mechanics, calls: ToolCall[], options: Partial<CallContext> = {}) =>
  executeCalls(m, calls, { receipts: [], cast, settings: m.settings, round: 1, ...env, ...options });
const single = (m: Mechanics, name: string, a: unknown) => run(m, [call(name, a)]);
const edit = (m: Mechanics, ...ops: unknown[]) => single(m, 'edit_sheets', { ops });
const buy = { sheet: 'Pilot', op: 'buy', name: 'Rope', qty: 2, price: 2, from: 'Trader' };
const debit = { sheet: 'Iris', op: 'add_stat', name: 'gold', amount: -1 };

describe('SN-034 flags and portable catalogue', () => {
  it('only explicit story settings enable mechanics; defaults are independent', () => {
    const m = defaultMechanics();
    expect(m.settings).toEqual({ enabled: false, functions: false, dice: 'dm', target: 'atLeast', rules: '', contextBudget: 6000, currency: 'Gold', journal: false, descriptions: {} });
    expect([mechanicsOn({}), functionsOn({ mechanics: m }), renderRules(m.settings, DEFAULT_PROMPTS), toolCatalogue(m.settings)]).toEqual([false, false, '', []]);
    m.settings.enabled = true;
    expect(mechanicsOn({ mechanics: m })).toBe(true);
    expect(functionsOn({ mechanics: m })).toBe(false);
    m.settings.descriptions.roll_dice = 'override';
    expect(defaultMechanics().settings.descriptions).toEqual({});
  });
  it('keeps stable order/bytes, no unions or strict schema, with nested description overrides', () => {
    const { settings } = on();
    settings.journal = true;
    settings.descriptions = { edit_sheets: 'Batch!', 'edit_sheets.ops.op': 'Action!' };
    const catalogue = toolCatalogue(settings), bytes = JSON.stringify(catalogue);
    expect(catalogue.map((t) => t.function.name)).toEqual(['roll_dice', 'create_sheet', 'edit_sheets', 'read_sheet', 'update_journal']);
    expect(bytes).toContain('"description":"Action!"');
    expect(catalogue[2]!.function.description).toBe('Batch!');
    expect(catalogue[2]!.function.parameters).not.toHaveProperty('description');
    expect(bytes).not.toMatch(/"(oneOf|anyOf|\$ref|strict)"|"type":\[/);
    expect(JSON.stringify(toolCatalogue({ ...settings, rules: 'different', target: 'atMost', contextBudget: 1250 }))).toBe(bytes);
    expect(toolCatalogue({ ...settings, dice: 'off', journal: false }).map((t) => t.function.name)).toEqual(['create_sheet', 'edit_sheets', 'read_sheet']);
  });
  it('uses the editable mode-specific instructions and honors a sheets-only campaign', () => {
    const p = { ...DEFAULT_PROMPTS, mechanics: 'rules={{rules}}', mechanicsTools: 'tools={{dice}}', diceRules: 'rules dice', dicePlayer: 'only on request' };
    const s = { ...on().settings, rules: 'A coin per passage.' };
    expect(renderRules({ ...s, functions: false }, p)).toBe('rules=A coin per passage.');
    expect(renderRules({ ...s, dice: 'rules' }, p)).toContain('tools=rules dice');
    expect(renderRules({ ...s, dice: 'player' }, p)).toContain('tools=only on request');
    expect(renderRules({ ...s, dice: 'off' }, p)).not.toContain('only on request');
  });
  it('rejects unknown functions and bad wire JSON/properties without changing anything', () => {
    const m = on();
    const bad = ['null', '[]', '{}x', JSON.stringify({ sheet: 'x'.repeat(16384) }), JSON.stringify({ sheet: '\u2600'.repeat(5500) })]
      .map((raw) => ({ ...call('read_sheet', {}), function: { name: 'read_sheet', arguments: raw } }));
    const r = run(m, [...bad, call('invented_tool', {}), call('create_sheet', { name: 'New' }),
      call('read_sheet', { sheet: 2 }), call('read_sheet', { sheet: 'x', write: true })]);
    expect(r.receipts.map((s) => s.code)).toEqual([...bad.map(() => 'invalid_json'), 'unknown_function', 'invalid_arguments', 'invalid_arguments', 'invalid_arguments']);
    expect(r.receipts[bad.length]!.tool).toBe('invented_tool');
    expect(r.receipts.at(-1)!.result).toMatch(/write; allowed: sheet/);
    expect(r.messages).toEqual(r.receipts.map((r) => ({ role: 'tool', tool_call_id: 'provider-call', content: r.result })));
    expect(r.mechanics).toBe(m);
  });
});

describe('creation, stable identity and player ownership', () => {
  it('creates a minimal monster (HP and attacks only) and returns its full confirmed sheet', () => {
    const m = on(), a = { name: 'Mist moth', kind: 'monster', stats: [{ name: 'HP', value: '003', max: 7 }], abilities: [{ name: 'Dust', text: 'Obscures the light' }] };
    const result = single(m, 'create_sheet', a), s = result.mechanics.sheets[0]!;
    expect(m.sheets).toEqual([]);
    expect(s).toMatchObject({ name: a.name, kind: 'monster', castId: null, rev: 1, createdBy: 'dm', items: [], conditions: [], stats: [{ name: 'HP', value: 3, max: 7 }] });
    expect(s.id).toMatch(/^sh_[0-9a-f]{16}$/);
    expect(result.messages[0]!.content).toContain(`### Mist moth (${s.id}) - monster, active`);
    expect(result.messages[0]!.content).toContain('Dust - Obscures the light');
    expect(single(m, 'create_sheet', a)).toEqual(result);
  });
  it('detects existing names/aliases in every status, prevents duplicate links and never creates narrative cast', () => {
    const m = market();
    const archived = ok(setStatus(m, 'TRADER', 'archived', env)), s = archived.sheets[1]!;
    for (const a of [{ name: 'Trader' }, { name: 'New', aliases: ['reed'] }]) {
      const r = single(archived, 'create_sheet', { kind: 'npc', ...a }).receipts[0]!;
      expect(r.code).toBe('name_taken');
      expect(r.result).toContain(s.id); expect(r.result).toContain('archived'); expect(r.result).toContain('set_status active');
    }
    expect(single(m, 'create_sheet', { kind: 'npc', name: 'Other', cast: 'c_seller' }).receipts[0]!.code).toBe('cast_linked');
    expect(single(m, 'create_sheet', { kind: 'npc', name: 'Other', cast: 'Nobody' }).receipts[0]!.code).toBe('invalid_cast');
    const created = single(m, 'create_sheet', { kind: 'companion', name: 'Guide', cast: 'Fern', status: 'absent' });
    expect(created.mechanics.sheets.at(-1)!.castId).toBe('c_fern');
    expect(created.presence).toEqual({ c_fern: false });
    expect(m.sheets[1]!.castId).toBe('c_seller'); // automatic, exact-name link to Reed
    expect(single(m, 'create_sheet', { kind: 'protagonist', name: 'x' }).receipts[0]!.code).toBe('protected');
    expect(cast).toHaveLength(3);
  });
  it('returns ambiguous ids and suggestions; an exact id wins', () => {
    const m = market();
    m.sheets.forEach((s) => s.aliases.push('A'));
    const [a, b, c] = run(m, [call('read_sheet', { sheet: 'a' }), call('read_sheet', { sheet: 'Reedie' }), call('read_sheet', { sheet: m.sheets[0]!.id })]).receipts;
    expect(a!.code).toBe('ambiguous_sheet'); expect(a!.result).toContain(m.sheets[1]!.id);
    expect(b!.code).toBe('unknown_sheet'); expect(b!.result).toContain('Reed (');
    expect(c!.ok).toBe(true);
  });
  it('lets the player change fields, relink, unlink or delete without writing through input references', () => {
    const m = market(), original = structuredClone(m);
    const revised = ok(updateSheet(m, 'Trader', { name: 'Reed of Fern', aliases: ['Trader'], abilities: [{ name: 'Mend', text: 'Fix rope' }] }, cast, env));
    const linked = ok(linkSheet(revised, 'Trader', 'c_fern', cast, env));
    const unlinked = ok(linkSheet(linked, 'Trader', null, cast, env));
    expect(linked.sheets[1]!.castId).toBe('c_fern');
    expect(unlinked.sheets[1]).toMatchObject({ castId: null, rev: 4, kind: 'npc', name: 'Reed of Fern' });
    expect(createSheet(m, { name: 'Double', kind: 'npc', castId: 'c_seller' }, cast, env)).toMatch(/^cast_linked/);
    expect(ok(deleteSheet(unlinked, 'Pilot')).sheets.map((s) => s.name)).toEqual(['Reed of Fern']);
    expect(m).toEqual(original);
  });
  it.each([
    [{ aliases: Array.from({ length: 7 }, (_, i) => `A${i}`) }, 'limit_reached'],
    [{ stats: Array.from({ length: 25 }, (_, i) => ({ name: `S${i}`, value: 1 })) }, 'limit_reached'],
    [{ items: [{ name: 'Bad', qty: 0 }] }, 'invalid_arguments'],
    [{ notes: 'x'.repeat(601) }, 'invalid_arguments'],
    [{ stats: [{ name: 'Class', value: 'Clerk', max: 4 }] }, 'invalid_arguments'],
    [{ kind: 'creature', abilities: [{ name: 'Run', text: 'x'.repeat(301) }] }, 'invalid_arguments'],
  ] as const)('rejects invalid creation data %# without a partial sheet', (extra, code) => {
    const result = single(on(), 'create_sheet', { name: 'Invalid', kind: 'creature', ...extra });
    expect(result.receipts[0]!.code).toBe(code);
    expect(result.mechanics.sheets).toEqual([]);
  });
});

describe('ordered transactions, field verbs and cast presence', () => {
  it('settles gauges, numeric and text stats, notes, abilities and conditions and confirms the stored spelling', () => {
    const m = market(), op = (op: string, rest: object) => ({ sheet: 'Pilot', op, ...rest });
    const first = edit(m, op('set_stat', { name: 'HP', value: '22', max: 12 }), op('add_stat', { name: 'hp', amount: -20 }),
      op('set_stat', { name: 'HP', value: 11 }), op('set_stat', { name: 'hp', max: 6 }),
      op('set_stat', { name: 'Rank', value: 'Sailor' }), op('set_stat', { name: 'Debt', value: -1 }),
      op('add_stat', { name: 'Debt', amount: -2 }), op('add_ability', { name: 'Jump', text: 'Clear a gap' }),
      op('add_condition', { name: 'Wet', note: 'Until dawn' }), op('set_notes', { text: 'Walked inland' }));
    expect(first.receipts[0]!.ok).toBe(true);
    expect(first.receipts[0]!.result).toMatch(/HP 11\/12 -> 6\/6 \(clamped\)/);
    expect(first.mechanics.sheets[0]).toMatchObject({ rev: 2, notes: 'Walked inland', stats: [
      { name: 'Gold', value: 5 }, { name: 'HP', value: 6, max: 6 }, { name: 'Rank', value: 'Sailor' }, { name: 'Debt', value: -3 },
    ] });
    const second = edit(first.mechanics, op('add_ability', { name: 'jump', text: 'Clear a wall' }), op('add_condition', { name: 'wet', note: 'Until noon' }),
      op('remove_condition', { name: 'wet' }), op('remove_ability', { name: 'jump' }), op('remove_stat', { name: 'rank' }));
    expect(second.mechanics.sheets[0]).toMatchObject({ rev: 3, abilities: [], conditions: [] });
    expect(second.receipts[0]!.result).toContain('ability:Jump Clear a gap -> Clear a wall');
    expect(edit(first.mechanics, op('add_stat', { name: 'Rank', amount: 1 })).receipts[0]!.code).toBe('not_numeric');
  });
  it('adds, merges, equips, gives and removes an item while keeping its description', () => {
    const r = edit(market(), { sheet: 'Reed', op: 'give', name: 'rope', qty: 2, to: 'Pilot' },
      { sheet: 'Pilot', op: 'equip', name: 'rope' }, { sheet: 'Pilot', op: 'unequip', name: 'Rope' },
      { sheet: 'Pilot', op: 'add_item', name: 'ROPE', source: 'crafted', text: 'Mended' }, { sheet: 'Pilot', op: 'remove_item', name: 'rope', qty: 3 });
    expect(r.receipts[0]!.ok).toBe(true);
    expect(r.mechanics.sheets[0]!.items).toEqual([]);
    expect(r.mechanics.sheets[1]!.items).toEqual([{ name: 'Rope', qty: 2, notes: 'Braided', equipped: true }]);
    expect(r.receipts[0]!.result).toContain('2 (equipped) - Braided -> 2 - Braided');
    expect(r.receipts[0]!.changes?.map((s) => s.name)).toEqual(['Reed', 'Iris']);
  });
  it('transfers currency and pays once per trade, with revisions for both parties', () => {
    const r = edit(market(), { sheet: 'Pilot', op: 'give', name: 'gold', qty: 1, to: 'Trader' }, { ...buy, currency: 'Silver', price: 0 });
    expect(r.receipts[0]!.ok).toBe(true);
    expect(r.mechanics.sheets[0]!.stats).toEqual([{ name: 'Gold', value: 4 }]);
    expect(r.mechanics.sheets[1]!.stats).toEqual([{ name: 'Gold', value: 1 }]);
    const bought = edit(market(), buy);
    expect(bought.receipts[0]!.result).toContain('Gold 5 -> 3');
    expect(bought.mechanics.sheets.map((s) => [s.stats[0]!.value, s.items[0]!.qty, s.rev])).toEqual([[3, 2, 2], [2, 2, 2]]);
    const sold = edit(bought.mechanics, { sheet: 'Pilot', op: 'sell', name: 'rope', qty: 2, price: 2, to: 'Trader' });
    expect(sold.mechanics.sheets.map((s) => [s.stats[0]!.value, s.items[0]?.qty ?? 0, s.rev])).toEqual([[5, 0, 3], [0, 4, 3]]);
  });
  it.each([
    [[{ ...buy, price: 7 }], 'insufficient_funds'],
    [[{ ...buy, qty: 5 }], 'insufficient_items'],
    [[{ sheet: 'Reed', op: 'sell', name: 'Rope', to: 'Iris', price: 8 }], 'insufficient_funds'],
    [[{ sheet: 'Pilot', op: 'give', name: 'Gold', qty: 8, to: 'Reed' }], 'insufficient_funds'],
    [[{ sheet: 'Pilot', op: 'give', name: 'Gold', to: 'Iris' }], 'invalid_arguments'],
    [[buy, debit], 'double_charge'],
    [[debit, buy], 'double_charge'],
    [[buy, { ...debit, sheet: 'Reed', amount: 1 }], 'double_charge'],
    [[buy, { sheet: 'Trader', op: 'give', name: 'Gold', to: 'Pilot' }], 'double_charge'],
    [[{ sheet: 'Reed', op: 'sell', to: 'Iris', name: 'Rope', price: 1 }, { sheet: 'Reed', op: 'set_stat', name: 'Gold', value: 1 }], 'double_charge'],
  ] as const)('rolls back both parties, revisions and presence: case %#', (ops, code) => {
    const m = market(), original = structuredClone(m);
    const r = edit(m, { sheet: 'Reed', op: 'set_status', status: 'absent' }, ...ops);
    expect(r.receipts[0]).toMatchObject({ code, ok: false, lines: [] });
    expect(r.receipts[0]!.changes).toBeUndefined(); expect(r.presence).toEqual({});
    expect(r.mechanics).toEqual(original); expect(m).toEqual(original);
  });
  it('S06: later calls see earlier successes only; malformed requests take precedence over a simulated shortage', () => {
    const m = market(), r = run(m, [
      call('edit_sheets', { ops: [buy] }),
      call('edit_sheets', { ops: [{ sheet: 'Pilot', op: 'give', name: 'Gold', qty: 1, to: 'Trader' },
        { sheet: 'Trader', op: 'give', name: 'Rope', qty: 5, to: 'Pilot' }, { op: 'unknown', forged: true }] }),
      call('edit_sheets', { ops: [{ sheet: 'Trader', op: 'set_status', status: 'absent' }, { sheet: 'Pilot', op: 'remove_item', name: 'Rope', qty: 5 }] }),
      call('read_sheet', { sheet: 'Pilot' }),
    ]);
    expect(r.receipts.map((r) => r.ok)).toEqual([true, false, false, true]);
    expect(r.messages[1]!.content).toMatch(/error invalid_arguments in op 3.*Nothing in this call was applied/);
    expect(r.messages[2]!.content).toMatch(/error insufficient_items in op 2 \(remove_item Pilot\).*holds 2 Rope/);
    expect(r.messages[3]!.content).toContain('Gold 3'); expect(r.mechanics.sheets[1]!.stats[0]!.value).toBe(2);
  });
  it('sets active/absent/archived by any identity, protects the protagonist, and only lets the DM delete creatures', () => {
    const m = market(), archive = edit(m, { sheet: 'Trader', op: 'set_status', status: 'archived' });
    expect(archive.presence).toEqual({ c_seller: false });
    expect(archive.mechanics.sheets[1]!.status).toBe('archived');
    const restored = edit(archive.mechanics, { sheet: ' tRaDer ', op: 'set_status', status: 'active' });
    expect(restored.presence).toEqual({ c_seller: true });
    expect(edit(m, { sheet: 'Pilot', op: 'set_status', status: 'absent' }).receipts[0]!.code).toBe('protected');
    expect(edit(m, { sheet: 'Trader', op: 'delete' }).receipts[0]!.code).toBe('not_deletable');
    const temp = add(m, { name: 'Mirror', kind: 'creature', aliases: ['Double'] });
    const gone = edit(temp, { sheet: 'Double', op: 'delete' });
    expect(gone.mechanics.sheets).toHaveLength(2); expect(gone.receipts[0]!.changes?.[0]?.deleted).toBe(true);
    expect(ok(setStatus(archive.mechanics, m.sheets[1]!.id, 'absent', env)).sheets[1]!.status).toBe('absent');
  });
  it.each([
    [{ op: 'remove_stat', name: 'missing' }, 'unknown_stat'], [{ op: 'remove_item', name: 'missing' }, 'unknown_item'],
    [{ op: 'equip', name: 'missing' }, 'unknown_item'], [{ op: 'remove_ability', name: 'missing' }, 'unknown_ability'],
    [{ op: 'remove_condition', name: 'missing' }, 'unknown_condition'], [{ op: 'add_stat', name: 'Gold', amount: -6 }, 'insufficient_funds'],
    [{ op: 'set_stat', name: 'X', value: 1e9 + 1 }, 'invalid_arguments'], [{ op: 'set_stat', name: 'X' }, 'invalid_arguments'],
    [{ op: 'add_item', qty: 2 }, 'invalid_arguments'], [{ op: 'set_notes', name: 'wrong', text: 'x' }, 'invalid_arguments'],
  ] as const)('rejects an invalid edit without a write: case %#', (op, code) => {
    const r = edit(market(), { sheet: 'Pilot', ...op });
    expect(r.receipts[0]!.code).toBe(code);
    expect(r.mechanics.sheets[0]!.rev).toBe(1);
  });
  it('caps the number of ops; two identical trades within one accepted batch are two actions', () => {
    const m = market();
    expect(edit(m, ...Array(13).fill(debit)).receipts[0]!.code).toBe('invalid_arguments');
    const r = edit(m, buy, buy);
    expect(r.mechanics.sheets[0]!.stats[0]!.value).toBe(1); expect(r.mechanics.sheets[0]!.items[0]!.qty).toBe(4);
    expect(r.mechanics.sheets.every((s) => s.rev === 2)).toBe(true);
  });
});

describe('operation identity and immutable dice', () => {
  it('S05/S07: rephrased resends dedupe across rounds and Continues, explicit repeats and retry-from-prestate do not', () => {
    const before = market(), first = single(before, 'edit_sheets', { ops: [buy], reason: 'shop' });
    const resent = call('edit_sheets', { reason: 'different reason', ops: [{ price: 2, from: ' Trader ', op: 'buy', sheet: ' Pilot ', name: 'Rope', qty: 2 }] }, 'different-id');
    const continued = run(first.mechanics, [resent], { round: 2, receipts: first.receipts });
    expect(continued.receipts[0]).toMatchObject({ code: 'duplicate', duplicateOf: '1', id: '2', callId: 'different-id', ok: false });
    expect(continued.messages[0]!.content).toContain(first.receipts[0]!.result);
    expect(continued.messages[0]!.content).toContain('actionOrdinal');
    expect(continued.mechanics.sheets[0]!.stats[0]!.value).toBe(3);
    const again = run(continued.mechanics, [call('edit_sheets', { ops: [buy], actionOrdinal: 2 })], { receipts: [...first.receipts, ...continued.receipts] });
    expect(again.receipts[0]).toMatchObject({ id: '3', ok: true }); expect(again.mechanics.sheets[0]!.stats[0]!.value).toBe(1);
    const retry = run(before, [resent], { receipts: [] });
    expect(retry.receipts[0]).toMatchObject({ id: '1', ok: true }); expect(retry.mechanics.sheets[0]!.stats[0]!.value).toBe(3);
  });
  it('never dedupes reads or prior failures', () => {
    const m = market(), expensive = { ...buy, price: 6 };
    const r = run(m, [call('edit_sheets', { ops: [expensive] }), call('edit_sheets', { ops: [{ ...debit, amount: 1 }] }),
      call('edit_sheets', { ops: [expensive] }), call('read_sheet', { sheet: 'Iris' }), call('read_sheet', { sheet: 'Iris' })]);
    expect(r.receipts.map((r) => r.ok)).toEqual([false, true, true, true, true]);
    expect(r.mechanics.sheets[0]!.stats[0]!.value).toBe(0);
  });
  it('reserves receipt capacity across Continues before rolling or editing any part of an oversized round', () => {
    const m = market(), read = call('read_sheet', { sheet: 'Pilot' });
    const first = run(m, Array.from({ length: 63 }, () => read)), rng = vi.fn(() => 1);
    const dice = call('roll_dice', { check: 'Tide', notation: 'd6' });
    expect(() => run(m, [dice, read], { receipts: first.receipts, rng })).toThrow(/64 mechanics receipts, including extensions/);
    expect(rng).not.toHaveBeenCalled(); expect(first.receipts).toHaveLength(63);
    const last = run(m, [dice], { receipts: first.receipts, rng });
    expect(last.receipts[0]).toMatchObject({ ok: true, id: '64' });
    expect(() => run(m, [dice], { receipts: [...first.receipts, ...last.receipts], rng })).toThrow(/64 mechanics receipts/);
    expect(rng).toHaveBeenCalledTimes(1);
  });
  it('rolls faces once and adds kept dice + both modifiers before resolving a fixed target', () => {
    const m = market(), faces = [2, 6, 4, 5], rng = vi.fn(() => faces.shift()!);
    const a = { sheet: 'Pilot', check: 'Read the tide', notation: ' 4D6 kh3 +2 ', modifier: -1, target: 18 };
    const r = run(m, [call('roll_dice', a), call('roll_dice', a)], { rng });
    expect(r.receipts[0]!.rolls?.[0]).toMatchObject({ faces: [2, 6, 4, 5], kept: [6, 5, 4], notation: '4d6kh3+2', modifier: 1,
      total: 16, target: 18, success: false, margin: -2, sheetId: m.sheets[0]!.id });
    expect(r.messages[0]!.content).toMatch(/Read the tide\n.*\[2, 6, 4, 5\].*= 16 vs 18 -> failure by 2/);
    expect(r.receipts[1]!.code).toBe('duplicate'); expect(rng).toHaveBeenCalledTimes(4);
  });
  it('resolves atMost, exact-target and targetless player rolls; no automatic criticals or damage', () => {
    const d = (notation: string, target?: number) => rollDice({ check: 'Tide', notation, target }, { target: 'atMost' }, () => 1);
    expect(d('2d20kl1-1', 0)).toMatchObject({ faces: [1, 1], kept: [1], total: 0, success: true, margin: 0 });
    expect(d('d20', 5)).toMatchObject({ total: 1, success: true, margin: 4 });
    expect(d('d20', 0)).toMatchObject({ success: false, margin: -1 });
    expect(d('d100')).toEqual({ check: 'Tide', notation: 'd100', faces: [1], modifier: 0, total: 1, target: null, success: null, margin: null });
  });
  it.each(['d1', 'd101', '21d6', '0d20', '2d6kh3', '2d6kl0', 'd20+12345', '2d6*3'])('rejects %s before consuming any entropy', (notation) => {
    const rng = vi.fn(() => 1);
    expect(rollDice({ check: 'Tide', notation }, on().settings, rng)).toMatch(/^invalid_notation/);
    expect(rng).not.toHaveBeenCalled();
  });
});

describe('budgeted context, durable records and journal', () => {
  it('includes the protagonist first, names omitted ids, and fetches omitted/archived sheets by id or alias', () => {
    let m = market();
    m = ok(updateSheet(m, 'Reed', { notes: 'x'.repeat(590) }, cast, env));
    m = add(m, { name: 'Harbor bird', kind: 'creature', aliases: ['Pip'], status: 'archived', notes: 'Knows the shoal' });
    m.settings.contextBudget = 220;
    const block = renderSheetsBlock(m, DEFAULT_PROMPTS);
    expect(block.text).toContain(`### Iris (${m.sheets[0]!.id})`); expect(block.chars).toBe(block.text.length);
    expect(block.chars).toBeLessThanOrEqual(220); expect(block.omitted).toBe(1);
    expect(block.text).toContain(`Omitted for space (use read_sheet): Reed (${m.sheets[1]!.id})`);
    expect(block.text).toContain(`Archived: Harbor bird (${m.sheets[2]!.id}) - creature`);
    expect(single(m, 'read_sheet', { sheet: m.sheets[1]!.id }).messages[0]!.content).toContain('x'.repeat(590));
    expect(single(m, 'read_sheet', { sheet: 'Pip' }).messages[0]!.content).toContain('Knows the shoal');
    m.settings.contextBudget = 30;
    const tiny = renderSheetsBlock(m, DEFAULT_PROMPTS);
    expect(tiny.text).toContain('Stats: Gold 5'); expect(tiny.text).not.toMatch(/Reed|Archived|omitted/i); // only the protagonist may overflow
    expect(renderSheetsBlock(on(), DEFAULT_PROMPTS).text).toContain('No sheets yet.');
  });
  it('keeps large journals and oversized templates from exceeding the budget', () => {
    const m = on(); Object.assign(m.settings, { journal: true, contextBudget: 72 });
    m.journal = { situation: 'j'.repeat(600), quests: [], objectives: [], rev: 1 };
    const block = renderSheetsBlock(m, DEFAULT_PROMPTS);
    expect(block.text).toContain('Journal: omitted for space.'); expect(block.chars).toBeLessThanOrEqual(72);
    const custom = renderSheetsBlock(m, { ...DEFAULT_PROMPTS, mechanicsState: 'template'.repeat(90) + '\n{{sheets}}' });
    expect(custom).toEqual({ text: 'No sheets yet.', chars: 14, omitted: 0 });
    const solo = add(on(), { name: 'Oversize moth', kind: 'creature', notes: 'x'.repeat(600) });
    solo.settings.contextBudget = 30;
    expect(renderSheetsBlock(solo, DEFAULT_PROMPTS)).toEqual({ text: `read_sheet ${solo.sheets[0]!.id}`, chars: 30, omitted: 1 });
  });
  it('prioritizes recently changed active sheets, caps the roster, and renders only the selected receipts/rolls', () => {
    const m = market(), base = { ...m.sheets[1]!, aliases: [], castId: null };
    m.sheets.push({ ...base, id: 'sh_recent', name: 'Later', updatedAt: 9999 },
      ...Array.from({ length: 43 }, (_, i) => ({ ...base, id: `sh_absent${i}`, name: `Absent${i}`, status: 'absent' as const })));
    const text = renderSheetsBlock(m, DEFAULT_PROMPTS).text;
    expect(text.indexOf('### Iris')).toBeLessThan(text.indexOf('### Later'));
    expect(text.indexOf('### Later')).toBeLessThan(text.indexOf('### Reed')); expect(text).toContain('+3 more');
    const r = run(m, [call('edit_sheets', { ops: [buy] }), call('edit_sheets', { ops: [{ ...buy, price: 100 }] })]);
    const d = rollDice({ check: 'Player check', notation: 'd6' }, m.settings, () => 2);
    if (typeof d === 'string') throw Error(d);
    const rec = renderRecord(r.receipts, [d], DEFAULT_PROMPTS);
    expect(rec).toContain('Gold 5 -> 3'); expect(rec).toContain('insufficient_funds'); expect(rec).toContain('Player check: d6: [2] = 2');
    expect(renderRecord([], undefined, DEFAULT_PROMPTS)).toBe('');
  });
  it('keeps journal inert when disabled and applies or rolls back an entire journal update', () => {
    const m = on();
    expect(single(m, 'update_journal', { situation: 'Raining' }).receipts[0]!.code).toBe('unknown_function');
    m.settings.journal = true;
    const start = single(m, 'update_journal', { situation: 'Raining', objectives: ['Find shelter.'], quests: [{ title: 'Find the cove', status: 'active' }] });
    const q = start.mechanics.journal!.quests[0]!;
    expect(q.id).toMatch(/^q_/); expect(start.mechanics.journal!.rev).toBe(1);
    const fail = single(start.mechanics, 'update_journal', { situation: 'Out of rain', quests: [{ id: 'q_missing', title: 'No', status: 'done' }] });
    expect(fail.receipts[0]!.code).toBe('unknown_quest'); expect(fail.mechanics.journal).toEqual(start.mechanics.journal);
    const changed = single(start.mechanics, 'update_journal', { quests: [{ id: q.id, title: q.title, status: 'done', progress: 'Reached shore' }] }).mechanics;
    expect(changed.journal!.objectives).toEqual(['Find shelter.']); expect(changed.journal!.rev).toBe(2);
    expect(renderSheetsBlock(changed, DEFAULT_PROMPTS).text).toContain('Reached shore');
    // Updating an existing quest by id may omit title and keep the existing title; adding a new quest still requires title.
    const noTitleUpdate = single(start.mechanics, 'update_journal', { situation: 's'.repeat(950), quests: [{ id: q.id, status: 'done', progress: 'Updated without repeating title' }] });
    expect(noTitleUpdate.receipts[0]!.ok).toBe(true);
    expect(noTitleUpdate.mechanics.journal!.situation).toHaveLength(950);
    expect(noTitleUpdate.mechanics.journal!.quests[0]).toMatchObject({ id: q.id, title: 'Find the cove', status: 'done', progress: 'Updated without repeating title' });
    expect(single(start.mechanics, 'update_journal', { situation: 's'.repeat(1001) }).receipts[0]!.code).toBe('invalid_arguments');
    expect(single(start.mechanics, 'update_journal', { quests: [{ status: 'active', progress: 'No title' }] }).receipts[0]!.code).toBe('invalid_arguments');
    changed.settings.journal = false;
    expect(renderSheetsBlock(changed, DEFAULT_PROMPTS).text).not.toContain('Reached shore');
  });
});
