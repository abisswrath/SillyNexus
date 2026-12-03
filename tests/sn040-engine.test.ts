import { describe, expect, it, vi } from 'vitest';
import { createSheet, defaultMechanics, executeCalls, type SheetDraft } from '../src/core/mechanics/index.ts';
import type { Mechanics, MechReceipt, ToolCall } from '../src/core/types.ts';

const oil = 'Wick oil', matches = 'Storm matches';
const env = { now: 1, rng: () => 1 };
const buy = { op: 'buy', sheet: 'Wren', from: 'Odalys', name: oil, price: 5 };
const sell = { op: 'sell', sheet: 'Chandler', to: 'Courier', name: oil, price: 5 };
const money = (sheet: string, amount: number) => ({ op: 'add_stat', sheet, name: 'Marks', amount });
const grant = (sheet: string, name: string, source: string) => ({ op: 'add_item', sheet, name, source });
const give = (sheet: string, to: string, name: string) => ({ op: 'give', sheet, to, name });
const take = (sheet: string, name: string) => ({ op: 'remove_item', sheet, name });
const args = (...ops: unknown[]) => ({ ops });
const call = (name: string, obj: object, id: string): ToolCall => ({ type: 'function', id, function: { name, arguments: JSON.stringify(obj) } });

function fixture(funds = 6, stock = 1): Mechanics {
  let m = defaultMechanics();
  Object.assign(m.settings, { enabled: true, functions: true, currency: 'Marks' });
  const sheets: SheetDraft[] = [
    { name: 'Wren', aliases: ['Courier'], kind: 'companion', stats: [{ name: 'Marks', value: funds }] },
    { name: 'Odalys', aliases: ['Chandler'], kind: 'npc', stats: [{ name: 'Marks', value: 8 }],
      items: stock ? [{ name: oil, qty: stock, notes: 'Sealed flask' }] : [] },
    { name: 'Kit', kind: 'companion' },
  ];
  for (const draft of sheets) {
    const next = createSheet(m, draft, [], env);
    if (typeof next === 'string') throw Error(next);
    m = next;
  }
  return m;
}
const run = (m: Mechanics, calls: ToolCall[], ledger: MechReceipt[] = [], round = 1, rng = env.rng) =>
  executeCalls(m, calls, { ...env, rng, cast: [], settings: m.settings, receipts: ledger, round });
const edit = (m: Mechanics, ops: unknown[], ledger: MechReceipt[] = []) => run(m, [call('edit_sheets', { ops }, 'wire')], ledger);
const holdings = (m: Mechanics) => m.sheets.slice(0, 2).map((s) => [s.stats[0]?.value, s.items.find((i) => i.name === oil)?.qty ?? 0]);

function rejected(m: Mechanics, r: ReturnType<typeof run>, kind: 'request' | 'constraint', code?: string) {
  expect(r.receipts[0]).toMatchObject({ ok: false, failureKind: kind, lines: [], ...(code ? { code } : {}) });
  expect(r.receipts[0]!.changes).toBeUndefined();
  expect(r.mechanics).toBe(m);
  expect(r.presence).toEqual({});
  expect(r.messages[0]!.content).toBe(r.receipts[0]!.result);
  if (kind === 'request') expect(r.messages[0]!.content).toMatch(/nothing.*fiction/i);
  return r.messages[0]!.content;
}

describe('SN-040 transaction requests versus fictional constraints', () => {
  it.each([
    [buy, sell], [sell, buy], [buy, take('Chandler', oil), money('Odalys', 5)],
    [take('Chandler', oil), buy], [buy, money('Courier', -5)], [money('Chandler', 5), buy],
    [give('Courier', 'Chandler', 'Marks'), buy], [buy, give('Chandler', 'Courier', oil)],
  ])('rejects mirrored or extra trade legs before evaluating a staged shortage: %#', (...ops) => {
    const m = fixture(), message = rejected(m, edit(m, ops), 'request');
    expect(message).toMatch(/buy|sell/);
    expect(message).not.toMatch(/has 1 Marks|holds 0 Wick oil|insufficient_|unknown_item/);
    expect(holdings(m)).toEqual([[6, 0], [8, 1]]);
  });
  it.each([
    [{ op: 'buy', sheet: 'Courier', name: oil, price: 1 }, /from/],
    [{ op: 'sell', sheet: 'Chandler', name: oil, price: 1 }, /to/],
    [{ ...buy, to: 'Kit' }, /to.*from/i],
    [{ ...buy, from: 'Courier' }, /different/],
    [{ ...give('Courier', 'Kit', 'Marks'), price: 1 }, /price/],
    [{ ...grant('Wren', matches, 'loot'), notes: 'Box' }, /notes.*text/i],
    [{ ...grant('Wren', matches, 'gift'), note: 'Box' }, /note.*text/i],
    [{ op: 'add_item', sheet: 'Wren', name: matches }, /source.*loot.*gift.*crafted/i],
  ] as const)('rejects incompatible or missing parameters with a correction: %#', (op, correction) => {
    const m = fixture();
    expect(rejected(m, edit(m, [op]), 'request')).toMatch(correction);
  });
  it('cites unchanged balances/stock even if a different, valid earlier op would have spent them', () => {
    const m = fixture(6, 2);
    const short = rejected(m, edit(m, [buy, buy]), 'constraint', 'insufficient_funds');
    expect(short).toMatch(/Wren.*has 6 Marks/i);
    expect(short).not.toMatch(/has 1 Marks/);
    const s = fixture(16, 1);
    const stock = rejected(s, edit(s, [buy, buy]), 'constraint', 'insufficient_items');
    expect(stock).toMatch(/Odalys.*holds 1 Wick oil/i);
    expect(stock).not.toMatch(/holds 0 Wick oil/);
    const one = rejected(m, edit(m, [{ ...buy, price: 7 }]), 'constraint', 'insufficient_funds');
    expect(one).toMatch(/Wren.*6 Marks/i); expect(one).toMatch(/7/);
  });
  it('does not narrate a shortage for an incompatible counter on the other sheet', () => {
    const m = fixture(0);
    m.sheets[1]!.stats[0]!.value = 'sealed';
    expect(rejected(m, edit(m, [buy]), 'request')).toMatch(/numeric counter/);
    expect(rejected(m, edit(m, [give('Wren', 'Odalys', 'Marks')]), 'request')).toMatch(/numeric counter/);
  });
  it('corrects one malformed request to either bilateral perspective, once, with confirmed state on both sheets', () => {
    for (const fixed of [buy, sell]) {
      const m = fixture(), first = edit(m, [buy, sell]);
      rejected(m, first, 'request');
      const result = edit(first.mechanics, [fixed], first.receipts);
      expect(result.receipts[0]!.ok).toBe(true);
      expect(result.receipts[0]!.failureKind).toBeUndefined();
      expect(holdings(result.mechanics)).toEqual([[1, 1], [13, 0]]);
      expect(result.mechanics.sheets[0]!.items[0]?.notes).toBe('Sealed flask');
      expect(result.receipts[0]!.changes).toHaveLength(2);
    }
  });
});

describe('SN-040 grants and transfer legs', () => {
  it('rejects the Flash unstocked grant plus two ad-hoc payment legs in either order, even when labelled loot', () => {
    const m = fixture();
    for (const source of [undefined, 'loot', 'gift', 'crafted']) {
      const ops = [{ op: 'add_item', sheet: 'Courier', name: matches, source }, money('Wren', -2), money('Chandler', 2)];
      rejected(m, edit(m, ops), 'request');
      rejected(m, edit(m, ops.toReversed()), 'request');
    }
  });
  it('does not settle a manual purchase in a different counter or add a matching leg to a backed transfer', () => {
    const m = fixture();
    for (const s of m.sheets.slice(0, 2)) s.stats.push({ name: 'Silver', value: 6 });
    const debit = { ...money('Wren', -2), name: 'Silver' }, credit = { ...money('Chandler', 2), name: 'Silver' };
    for (const ops of [[debit, credit, grant('Wren', matches, 'crafted')],
      [give('Odalys', 'Courier', oil), grant('Wren', oil, 'loot')],
      [give('Courier', 'Chandler', 'Silver'), { ...credit, amount: 1 }]]) {
      expect(rejected(m, edit(m, ops), 'request')).toMatch(/give/);
    }
  });
  it('records unowned loot, untracked gifts and crafted stock; owned gifts transfer rather than copy', () => {
    const m = fixture(), first = edit(m, [grant('Wren', 'Torn chart', 'loot'), { ...grant('Kit', 'Thread', 'gift'), text: 'Spun silk' },
      grant('Wren', 'Tin hook', 'crafted')]);
    expect(first.receipts[0]!.ok).toBe(true);
    expect(first.mechanics.sheets[0]!.items.map((i) => i.name)).toEqual(['Torn chart', 'Tin hook']);
    expect(first.mechanics.sheets[2]!.items[0]).toEqual({ name: 'Thread', qty: 1, notes: 'Spun silk' });
    expect(rejected(m, edit(m, [grant('Courier', oil, 'gift')]), 'request')).toMatch(/give/);
    expect(rejected(m, edit(m, [take('Chandler', oil), grant('Wren', oil, 'loot')]), 'request')).toMatch(/give/);
    const gift = edit(m, [give('Chandler', 'Courier', oil)]);
    expect(gift.receipts[0]!.ok).toBe(true);
    expect(holdings(gift.mechanics)).toEqual([[6, 1], [8, 0]]);
  });
  it('protects missing stock across calls and Extend without inventing off-ledger ownership or locking unrelated loot', () => {
    const m = fixture(), attempted = { ...buy, name: matches, price: 2 };
    const shortage = edit(m, [attempted]);
    expect(rejected(m, shortage, 'constraint', 'insufficient_items')).toMatch(/Odalys.*holds 0 Storm matches/);
    for (const ops of [[grant('Courier', matches, 'loot')], [grant('Chandler', matches, 'crafted')],
      [money('Courier', -2)], [money('Chandler', 2)], [give('Courier', 'Chandler', 'Marks')]]) {
      const next = run(m, [call('edit_sheets', { ops }, 'new-wire-id')], shortage.receipts, 2);
      expect(rejected(m, next, 'request')).toMatch(/receipt.*1.*insufficient_items/i);
    }
    expect(edit(m, [grant('Wren', 'Coin mold', 'crafted')], shortage.receipts).receipts[0]!.ok).toBe(true);
    expect(edit(m, [grant('Wren', matches, 'loot')]).receipts[0]!.ok).toBe(true); // independent turn/version
  });
  it('does not turn a declined price into a free owned gift, but allows real funding and a corrected purchase', () => {
    const m = fixture(4), failed = edit(m, [buy]);
    rejected(m, failed, 'constraint', 'insufficient_funds');
    for (const ops of [[give('Chandler', 'Courier', oil)], [{ ...buy, price: 0 }], [grant('Wren', oil, 'gift')]]) {
      expect(rejected(m, edit(m, ops, failed.receipts), 'request')).toMatch(/receipt.*1.*insufficient_funds/i);
    }
    const funded = edit(m, [give('Chandler', 'Wren', 'Marks')], failed.receipts);
    expect(funded.receipts[0]!.ok).toBe(true);
    const paid = edit(funded.mechanics, [buy], [...failed.receipts, ...funded.receipts]);
    expect(holdings(paid.mechanics)).toEqual([[0, 1], [12, 0]]);
  });
  it('uses the ledger to refuse mirrored settlement or an extra seller credit after a successful purchase', () => {
    const first = edit(fixture(16, 2), [buy]);
    for (const op of [sell, money('Chandler', 5), take('Chandler', oil)]) {
      const next = edit(first.mechanics, [op], first.receipts);
      expect(rejected(first.mechanics, next, 'request')).toMatch(/receipt.*1/i);
    }
  });
  it('does not convert a rejected manual payment into a standalone grant by dropping the counter rows', () => {
    const m = fixture(), bad = edit(m, [{ op: 'add_item', sheet: 'Wren', name: matches, notes: 'Dry' }, money('Wren', -2), money('Odalys', 2)]);
    rejected(m, bad, 'request');
    expect(rejected(m, edit(m, [grant('Wren', matches, 'loot')], bad.receipts), 'request')).toMatch(/receipt.*1.*invalid_arguments/i);
  });
  it('uses confirmed before/after values, not the current balance, to identify partial set_stat payments', () => {
    const first = edit(fixture(), [{ op: 'set_stat', sheet: 'Wren', name: 'Marks', value: 4 }]);
    expect(first.receipts[0]!.ok).toBe(true);
    for (const op of [{ op: 'set_stat', sheet: 'Odalys', name: 'Marks', value: 10 }, grant('Wren', matches, 'loot')]) {
      expect(rejected(first.mechanics, edit(first.mechanics, [op], first.receipts), 'request')).toMatch(/receipt.*1/i);
    }
  });
  it('keeps an intermediary from minting the declined stock for a transfer, without blocking established donors', () => {
    const m = fixture(), failed = edit(m, [{ ...buy, name: matches }]);
    const transfer = give('Kit', 'Courier', matches), craft = grant('Kit', matches, 'crafted');
    expect(rejected(m, edit(m, [craft, transfer], failed.receipts), 'request')).toMatch(/receipt.*1.*insufficient_items/i);
    const extra = edit(m, [craft], failed.receipts);
    expect(extra.receipts[0]!.ok).toBe(true);
    expect(rejected(extra.mechanics, edit(extra.mechanics, [transfer], [...failed.receipts, ...extra.receipts]), 'request')).toMatch(/receipt.*1/i);
    const created = run(m, [call('create_sheet', { kind: 'npc', name: 'New vendor', items: [{ name: matches, qty: 1 }] }, 'new')], failed.receipts);
    expect(created.receipts[0]!.ok).toBe(true);
    expect(rejected(created.mechanics, edit(created.mechanics, [{ ...buy, name: matches, from: 'New vendor' }],
      [...failed.receipts, ...created.receipts]), 'request')).toMatch(/receipt.*1/i);
    const stocked = fixture();
    stocked.sheets[2]!.items.push({ name: matches, qty: 1 });
    const noSale = edit(stocked, [{ ...buy, name: matches }]);
    const realGift = edit(stocked, [transfer], noSale.receipts);
    expect(realGift.receipts[0]!.ok).toBe(true);
    expect(realGift.mechanics.sheets[2]!.items).toEqual([]);
  });
  it('can consult a legacy refusal without replaying it, inventing classification or endorsing historical numbers', () => {
    const m = fixture(), [r] = edit(m, [{ ...buy, name: matches }]).receipts;
    const legacy = { ...r!, result: 'Historical tool answer with a provisional number.' };
    delete legacy.failureKind;
    const next = edit(m, [grant('Wren', matches, 'crafted')], [legacy]);
    const text = rejected(m, next, 'request');
    expect(text).toMatch(/receipt.*1/i); expect(text).not.toContain('provisional number');
    expect(legacy).not.toHaveProperty('failureKind');
  });
});

describe('SN-040 action identity in one version', () => {
  it('uses actionOrdinal, not repeat, reason, regenerated IDs or Extend, to distinguish two intentional purchases', () => {
    const m = fixture(20, 4), body = args(buy), first = run(m, [call('edit_sheets', body, 'old')]);
    const second = run(first.mechanics, [call('edit_sheets', { ...body, repeat: true, reason: 'wire retry' }, 'regen'),
      call('edit_sheets', { ...body, actionOrdinal: 1 }, 'explicit-one'),
      call('edit_sheets', { ...body, actionOrdinal: 2 }, 'old'),
      call('edit_sheets', { ...body, actionOrdinal: 2, repeat: true }, 'regen-again')], first.receipts, 1);
    expect(second.receipts.map((r) => [r.ok, r.duplicateOf])).toEqual([[false, '1'], [false, '1'], [true, undefined], [false, '4']]);
    expect(holdings(second.mechanics)).toEqual([[10, 2], [18, 2]]);
    expect(first.receipts[0]!.key).toBe('edit_sheets\n{"ops":[{"from":"Odalys","name":"Wick oil","op":"buy","price":5,"sheet":"Wren"}]}');
    expect(second.receipts[2]!.key).not.toBe(first.receipts[0]!.key);
  });
  it('does not draw twice on legacy repeat:true redelivery; a second ordinal draws once and invalid ordinals never draw', () => {
    const m = fixture(), rng = vi.fn(() => 3), body = { check: 'Weather', notation: 'd6', repeat: true };
    const result = run(m, [body, { ...body, reason: undefined }, { ...body, actionOrdinal: 2 }, { ...body, actionOrdinal: 2 },
      ...[0, -1, 2.5, '2'].map((actionOrdinal) => ({ ...body, actionOrdinal }))].map((a, i) => call('roll_dice', a, `id${i}`)), [], 1, rng);
    expect(result.receipts.map((r) => r.code ?? 'ok')).toEqual(['ok', 'duplicate', 'ok', 'duplicate', ...Array(4).fill('invalid_arguments')]);
    expect(rng).toHaveBeenCalledTimes(2);
  });
  it('honors previously applied grant keys as history without running legacy grant semantics', () => {
    const m = fixture(), obj = args({ op: 'add_item', sheet: 'Courier', name: matches });
    const old: MechReceipt = { id: '1', round: 1, tool: 'edit_sheets', ok: true, callId: 'old', args: JSON.stringify(obj),
      key: 'edit_sheets\n{"ops":[{"name":"Storm matches","op":"add_item","sheet":"Courier"}]}', result: 'ok historical grant', lines: [] };
    const repeat = run(m, [call('edit_sheets', { ...obj, repeat: true }, 'regenerated')], [old]);
    expect(repeat.receipts[0]).toMatchObject({ ok: false, code: 'duplicate', duplicateOf: '1' });
    expect(repeat.mechanics).toBe(m);
    expect(edit(m, obj.ops).receipts[0]).toMatchObject({ ok: false, failureKind: 'request', code: 'invalid_arguments' });
  });
});
