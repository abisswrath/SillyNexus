import type { Mechanics, MechReceipt, MechSheet } from '../types.ts';
import { parseOp } from './catalogue.ts';
import { fail, fold, hasName, isObj, MechanicsError, type Obj } from './common.ts';
import { MAX_ARGS_BYTES } from './ledger.ts';
import { resolveSheet, sheetLabel } from './sheets.ts';

type Parties = { buyer?: string; seller?: string };
type Trade = Parties & { item: string; currency: string; price: number; qty: number };
type Move = { party: string; name: string; kind: 'stock' | 'counter'; delta: number };
type Intent = { op: string; trade?: Trade; moves: Move[] };
type PreparedOp = ReturnType<typeof parseOp> & { sheet: MechSheet; other?: MechSheet };
type Past = { r: MechReceipt; ordinal: unknown; intents: Intent[]; trades: Trade[]; grants: Move[] };

export function atOp<T>(i: number, raw: unknown, fn: () => T): T {
  try { return fn(); }
  catch (e) {
    if (e instanceof MechanicsError) {
      const label = isObj(raw) && typeof raw.op === 'string' && typeof raw.sheet === 'string' ? ` (${raw.op} ${raw.sheet})` : '';
      e.op = `${i + 1}${label}`;
    }
    throw e;
  }
}

const numeric = (v: unknown) => typeof v === 'string' || typeof v === 'number' ? Number(v) : NaN;
function intent(row: Obj, sheet: MechSheet | undefined, other: MechSheet | undefined, currency: string): Intent {
  const op = typeof row.op === 'string' ? row.op : '', name = typeof row.name === 'string' ? fold(row.name) : '', qty = numeric(row.qty ?? 1);
  const moves: Move[] = [];
  if (name && (op === 'buy' || op === 'sell')) return { op, moves, trade: {
    buyer: (op === 'buy' ? sheet : other)?.id, seller: (op === 'sell' ? sheet : other)?.id, item: name,
    currency: typeof row.currency === 'string' ? fold(row.currency) : currency, price: numeric(row.price), qty,
  } };
  if (!name || !sheet) return { op, moves };
  const stat = sheet.stats[hasName(sheet.stats, name)];
  if (op === 'add_item' || op === 'remove_item') {
    moves.push({ party: sheet.id, name, kind: 'stock', delta: op === 'add_item' ? qty : -qty });
  } else if (op === 'give' && other) {
    const kind = name === currency || (typeof stat?.value === 'number' && stat.max === undefined) ? 'counter' : 'stock';
    moves.push({ party: sheet.id, name, kind, delta: -qty }, { party: other.id, name, kind, delta: qty });
  } else if (op === 'set_stat' || op === 'remove_stat' || op === 'add_stat') {
    const before = Number(stat?.value ?? 0);
    const delta = op === 'add_stat' ? numeric(row.amount) : op === 'remove_stat' ? -before : numeric(row.value ?? before) - before;
    moves.push({ party: sheet.id, name, kind: 'counter', delta });
  }
  return { op, moves };
}
const sameParties = (a: Trade, b: Trade) => a.buyer === b.buyer && a.seller === b.seller && a.item === b.item;
const sameTerms = (a: Trade, b: Trade) => sameParties(a, b) && a.currency === b.currency && a.price === b.price && a.qty === b.qty;
const touches = (t: Trade, m: Move) => (m.party === t.buyer || m.party === t.seller) && m.name === (m.kind === 'stock' ? t.item : t.currency);

function paymentCounters(intents: Intent[], currency: string) {
  const names = new Set([currency]), moves = intents.flatMap((i) => i.moves);
  for (const x of moves) if (x.kind === 'counter'
    && moves.some((y) => y.kind === 'stock' && y.party === x.party && x.delta * y.delta < 0)
    && moves.some((y) => y.kind === 'counter' && y.party !== x.party && y.name === x.name && y.delta === -x.delta)) names.add(x.name);
  return names;
}
function manualSplit(a: Intent, b: Intent, currencies: ReadonlySet<string>): boolean {
  // Two backed gifts remain distinct; a grant/removal or a raw counter write is not a transfer.
  if (a.op === 'give' && b.op === 'give') return false;
  return a.moves.some((x) => b.moves.some((y) => {
    if (x.kind !== y.kind) {
      const counter = x.kind === 'counter' ? x : y;
      return x.party === y.party && x.delta * y.delta < 0 && currencies.has(counter.name);
    }
    if ((a.op === 'give' || b.op === 'give') && x.party === y.party && x.name === y.name && x.delta !== 0 && x.delta === y.delta) return true;
    if (x.party === y.party || x.name !== y.name || x.delta * y.delta >= 0) return false;
    if (x.kind === 'stock') return a.op !== 'give' && b.op !== 'give';
    return currencies.has(x.name) && x.delta === -y.delta && a.op !== 'give' && b.op !== 'give';
  }));
}
function sameBatch(a: Intent, b: Intent, currencies: ReadonlySet<string>) {
  if ((a.trade && b.trade && a.op !== b.op && sameParties(a.trade, b.trade))
    || (a.trade && b.moves.some((m) => touches(a.trade!, m))) || (b.trade && a.moves.some((m) => touches(b.trade!, m)))) {
    fail('double_charge', 'Use one buy (from seller) or sell (to buyer). It already moves the stock, debits the buyer and credits the seller; remove the extra leg');
  }
  if (manualSplit(a, b, currencies)) fail('split_transaction', 'Use one buy/sell for a paid acquisition, or give from the owner for a transfer. Do not write separate payment or stock legs');
}

function historicalSheet(m: Mechanics, ref: unknown) {
  if (typeof ref !== 'string' || ref.length > 64) return;
  const q = fold(ref), id = m.sheets.find((s) => s.id === ref.trim());
  if (id) return id;
  let matches = m.sheets.filter((s) => fold(s.name) === q);
  if (!matches.length) matches = m.sheets.filter((s) => s.aliases.some((a) => fold(a) === q));
  return matches.length === 1 ? matches[0] : undefined;
}
function pastEdits(m: Mechanics, ledger: readonly MechReceipt[], currency: string): Past[] {
  return ledger.flatMap((r) => {
    if (r.tool !== 'edit_sheets' && !(r.tool === 'create_sheet' && r.ok)) return [];
    if (r.code && ['duplicate', 'invalid_json', 'unknown_function', 'call_limit', 'turn_limit'].includes(r.code)) return [];
    // Imported keys carry remapped sheet ids; raw args remain the original wire evidence.
    const prefix = `${r.tool}\n`, raw = r.key.startsWith(prefix) ? r.key.slice(prefix.length) : r.args;
    if (raw.length > 2 * MAX_ARGS_BYTES) return [];
    let a: unknown;
    try { a = JSON.parse(raw); } catch { return []; }
    if (!isObj(a)) return [];
    if (r.tool === 'create_sheet') {
      const party = r.changes?.find((c) => c.created)?.sheetId;
      if (!party || !Array.isArray(a.items)) return [];
      const grants: Move[] = a.items.flatMap((v) => isObj(v) && typeof v.name === 'string'
        ? [{ party, kind: 'stock', name: fold(v.name), delta: numeric(v.qty ?? 1) }] : []);
      return [{ r, ordinal: 1, intents: [], trades: [], grants }];
    }
    if (!Array.isArray(a.ops) || a.ops.length > 12) return [];
    const intents = a.ops.filter(isObj).map((row) =>
      intent(row, historicalSheet(m, row.sheet), historicalSheet(m, row.op === 'buy' ? row.from : row.to), currency));
    if (r.ok) for (const i of intents) {
      if (i.op !== 'set_stat' && i.op !== 'remove_stat') continue;
      for (const move of i.moves) {
        const fields = r.changes?.find((c) => c.sheetId === move.party)?.changes.filter((f) => fold(f.field) === move.name);
        if (fields?.length) move.delta = numeric(fields.at(-1)!.after ?? 0) - numeric(fields[0]!.before ?? 0);
      }
    }
    const trades = intents.flatMap((i) => i.trade ? [i.trade] : []);
    // A rejected manual purchase is still recognizable when its next delivery drops the payment rows.
    if (!r.ok && !trades.length) for (const i of intents) {
      const item = i.op === 'add_item' && i.moves[0];
      if (!item) continue;
      const legs = intents.flatMap((i) => i.moves).filter((x) => x.kind === 'counter');
      const pay = legs.find((x) => x.party === item.party && x.delta < 0);
      if (pay) trades.push({ buyer: item.party, seller: legs.find((x) => x.party !== item.party && x.name === pay.name && x.delta === -pay.delta)?.party,
        item: item.name, currency: pay.name, price: -pay.delta, qty: item.delta });
    }
    return [{ r, ordinal: a.actionOrdinal ?? 1, intents, trades, grants: r.ok ? intents.filter((i) => i.op === 'add_item').flatMap((i) => i.moves) : [] }];
  });
}
function extraLeg(t: Trade, i: Intent, rejected: boolean) {
  if (i.op === 'give' && !i.moves.every((m) => touches(t, m))) return false; // a different donor/recipient is not this exchange
  return i.moves.some((m) => {
    if (!touches(t, m)) return false;
    if (m.kind === 'stock') return m.party === t.buyer ? m.delta > 0 : m.delta < 0 || (rejected && i.op === 'add_item');
    return m.party === t.buyer ? m.delta < 0 : m.delta > 0;
  });
}
function contradictsReceipt(r: MechReceipt): never {
  const why = r.ok ? 'already settled the exchange; do not apply a second leg'
    : !r.failureKind ? 'did not settle the earlier request; its historical result does not authorize creating stock or skipping payment'
    : r.code === 'insufficient_items' ? 'did not settle: missing stock cannot be supplied by relabelling the purchase as loot, a gift or crafting'
    : r.code === 'insufficient_funds' ? 'did not settle: do not skip payment or turn this purchase into a free grant'
    : 'did not settle: correct the transaction, not its individual legs';
  return fail('transaction_conflict', `Receipt ${r.id} (${r.ok ? 'applied' : r.code}) ${why}. Use one stock-backed buy/sell with a funded buyer`);
}
function usesNewStock(m: Mechanics, rejected: Past, t: Trade, current: Intent, batch: Intent[], later: Past[]): boolean {
  const stock = current.op === 'give' ? current.moves.find((v) => v.kind === 'stock' && v.delta < 0) : undefined;
  const donor = current.trade?.seller ?? stock?.party, receiver = current.trade?.buyer ?? current.moves[1]?.party;
  const item = current.trade?.item ?? stock?.name, qty = current.trade?.qty ?? Math.abs(stock?.delta ?? 0);
  if (!donor || !receiver || item !== t.item || (receiver !== t.buyer && receiver !== t.seller)) return false;
  const match = (v: Move) => v.party === donor && v.name === item;
  const newlyGranted = later.filter((p) => Number(p.r.id) > Number(rejected.r.id)).flatMap((p) => p.grants)
    .filter(match).reduce((sum, v) => sum + v.delta, 0);
  if (!newlyGranted && !batch.some((i) => i.op === 'add_item' && i.moves.some(match))) return false;
  const held = m.sheets.find((s) => s.id === donor)?.items.find((x) => fold(x.name) === item)?.qty ?? 0;
  return held - newlyGranted < qty;
}

function checkCounter(s: MechSheet, name: string) {
  const v = s.stats[hasName(s.stats, name)];
  if (v && (typeof v.value !== 'number' || v.max !== undefined)) fail('not_numeric', `Use a numeric counter (no maximum) for ${name} on ${sheetLabel(s)}`);
}

/** Validate against the same starting sheets regardless of row order, before evaluating any in-world shortage. */
export function prepareBatch(m: Mechanics, args: Obj, currencyName: string, ledger: readonly MechReceipt[]) {
  if (!Array.isArray(args.ops) || args.ops.length < 1 || args.ops.length > 12) fail('invalid_arguments', 'ops must contain 1..12 operations');
  const rows: PreparedOp[] = args.ops.map((raw, i) => atOp(i, raw, () => {
    const parsed = parseOp(raw), { op, row } = parsed, sheet = resolveSheet(m, row.sheet);
    const other = op === 'buy' ? resolveSheet(m, row.from) : op === 'give' || op === 'sell' ? resolveSheet(m, row.to) : undefined;
    if (other?.id === sheet.id) fail('invalid_arguments', 'The two parties must be different sheets');
    return { ...parsed, sheet, other };
  }));
  const currency = fold(currencyName), intents = rows.map((r) => intent(r.row, r.sheet, r.other, currency));
  const currencies = paymentCounters(intents, currency);
  for (const [j, b] of intents.entries()) atOp(j, rows[j]!.row, () => {
    for (const a of intents.slice(0, j)) sameBatch(a, b, currencies);
  });
  const history = intents.some((i) => i.trade || i.moves.length) ? pastEdits(m, ledger, currency) : [];
  for (const [index, i] of intents.entries()) atOp(index, rows[index]!.row, () => {
    for (const past of history) {
      const { r, trades, intents: old, ordinal } = past;
      for (const t of trades) {
        if (!r.ok && history.some((p) => p.r.ok && Number(p.r.id) > Number(r.id) && p.trades.some((settled) => sameParties(t, settled)))) continue;
        if (!r.ok && usesNewStock(m, past, t, i, intents, history)) contradictsReceipt(r);
        if (extraLeg(t, i, !r.ok) || (i.trade && (r.ok
          ? ordinal === (args.actionOrdinal ?? 1) && sameTerms(t, i.trade)
          : i.trade.price === 0 && t.price > 0 && sameParties(t, i.trade)))) contradictsReceipt(r);
      }
      if (r.ok && i.trade && old.some((o) => extraLeg(i.trade!, o, false))) {
        fail('transaction_conflict', `Receipt ${r.id} already applied a matching payment or stock leg. Do not count it a second time in a buy/sell`);
      }
      if (r.ok && old.some((o) => manualSplit(o, i, currencies))) {
        fail('split_transaction', `Do not complete receipt ${r.id} with a separate payment or stock leg. Use buy/sell for a paid exchange or give from an owner`);
      }
    }
    const { op, row, name, sheet, other } = rows[index]!;
    const counter = i.trade?.currency ?? (op === 'give' && i.moves[0]?.kind === 'counter' ? name : undefined);
    if (counter && other) { checkCounter(sheet, counter); checkCounter(other, counter); }
    if (op === 'add_item' && row.source === 'gift') {
      const owner = m.sheets.find((s) => s.id !== sheet.id && hasName(s.items, name) !== -1);
      if (owner) fail('owned_item', `${sheetLabel(owner)} holds ${name}; use give from the owner to transfer an unpaid gift, not add_item`);
    }
  });
  return rows;
}
