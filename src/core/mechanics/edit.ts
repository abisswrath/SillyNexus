import { SHEET_STATUSES } from '../types.ts';
import type { Mechanics, MechItem, MechReceipt, MechSheet, MechStat, SheetChangeSet } from '../types.ts';
import type { Op } from './catalogue.ts';
import { choice, clamp, editTime, fail, fold, hasName, integer, limit, LIMITS, statValue, text,
  type EditEnvironment, type Obj } from './common.ts';
import { makeStat, sheetLabel } from './sheets.ts';
import { atOp, prepareBatch } from './transactions.ts';

export const statText = (s?: MechStat) => s ? `${s.value}${s.max === undefined ? '' : `/${s.max}`}` : null;
const itemText = (i?: MechItem) => i ? `${i.qty}${i.equipped ? ' (equipped)' : ''}${i.notes ? ` - ${i.notes}` : ''}` : '0';

/** One instance operates on one staged clone; its changes and presence are discarded together on error. */
class Batch {
  m: Mechanics;
  confirmed: Mechanics;
  currency: string;
  changes = new Map<string, SheetChangeSet>();
  presence = new Map<string, boolean>();
  constructor(m: Mechanics, confirmed: Mechanics, currency: string) { this.m = m; this.confirmed = confirmed; this.currency = currency; }
  private log(s: MechSheet): SheetChangeSet {
    let c = this.changes.get(s.id);
    if (!c) { c = { sheetId: s.id, name: s.name, changes: [] }; this.changes.set(s.id, c); }
    return c;
  }
  private change(s: MechSheet, field: string, before: string | null, after: string | null, clamped = false) {
    this.log(s).changes.push({ field, before, after, ...(clamped ? { clamped: true } : {}) });
  }
  private original(s: MechSheet) { return this.confirmed.sheets.find((saved) => saved.id === s.id)!; }
  private lacksFunds(s: MechSheet, name: string, debit: number, shortfall: number): never {
    const saved = this.original(s), balance = statText(saved.stats[hasName(saved.stats, name)]) ?? '0';
    return fail('insufficient_funds', `${sheetLabel(saved)} has ${balance} ${name} before this call; the requested debit is ${debit} ${name} and the batch is short by ${shortfall}`, 'constraint');
  }
  private counter(s: MechSheet, name: string, amount: number) {
    const saved = s.stats[hasName(s.stats, name)];
    if (saved && (typeof saved.value !== 'number' || saved.max !== undefined)) fail('not_numeric', `${name} must be a numeric counter (no maximum)`);
    const before = saved && typeof saved.value === 'number' ? saved.value : 0;
    if (before + amount < 0) this.lacksFunds(s, name, -amount, -(before + amount));
    const after = integer(before + amount, name);
    this.change(s, saved?.name ?? name, String(before), String(after));
    if (saved) saved.value = after;
    else if (amount !== 0) {
      limit(s.stats.length + 1, LIMITS.stats, 'stats');
      s.stats.push({ name, value: after });
    }
  }
  private put(s: MechSheet, name: string, qty: number, note?: string) {
    const item = s.items[hasName(s.items, name)], before = itemText(item);
    if (item) {
      if (item.qty + qty > 10000) fail('limit_reached', `${name} would exceed 10000 items`);
      item.qty += qty;
      if (note !== undefined) item.notes = note;
      this.change(s, `item:${item.name}`, before, itemText(item));
    } else {
      limit(s.items.length + 1, LIMITS.items, 'items');
      const added = { name, qty, ...(note !== undefined ? { notes: note } : {}) };
      s.items.push(added);
      this.change(s, `item:${name}`, before, itemText(added));
    }
  }
  private take(s: MechSheet, name: string, qty: number, transfer = false): MechItem {
    const i = hasName(s.items, name), item = s.items[i];
    if (!item && !transfer && !this.original(s).items.some((v) => fold(v.name) === fold(name))) {
      fail('unknown_item', `remove_item requires an existing item named ${name} on ${sheetLabel(s)}`);
    }
    if (!item || item.qty < qty) {
      const saved = this.original(s), stock = saved.items[hasName(saved.items, name)]?.qty ?? 0;
      fail('insufficient_items', `${sheetLabel(saved)} holds ${stock} ${name} before this call; the requested quantity is ${qty} and the batch is short by ${qty - (item?.qty ?? 0)}`, 'constraint');
    }
    const before = itemText(item);
    item.qty -= qty;
    if (!item.qty) s.items.splice(i, 1);
    this.change(s, `item:${item.name}`, before, item.qty ? itemText(item) : '0');
    return item;
  }
  private receive(s: MechSheet, item: MechItem, qty: number) {
    // A transfer does not equip the recipient or overwrite their existing item's description.
    this.put(s, item.name, qty, hasName(s.items, item.name) === -1 ? item.notes : undefined);
  }
  private stat(s: MechSheet, op: Op, name: string, row: Obj) {
    const i = hasName(s.stats, name), old = s.stats[i], before = statText(old);
    name = old?.name ?? name;
    if (!old && op !== 'set_stat') fail('unknown_stat', `${op} requires an existing stat named ${name} on ${sheetLabel(s)}`);
    if (op === 'remove_stat') {
      s.stats.splice(i, 1);
      this.change(s, name, before, null);
      return;
    }
    let value: number | string, max = old?.max;
    if (op === 'set_stat') {
      if (row.max !== undefined) max = integer(row.max, 'max', 0);
      value = row.value === undefined ? old?.value ?? 0 : statValue(row.value);
    } else {
      if (typeof old!.value !== 'number') fail('not_numeric', `add_stat requires a numeric ${name} stat`);
      value = old!.value + integer(row.amount, 'amount');
    }
    if (max === undefined && typeof value === 'number' && value < 0 && fold(name) === fold(this.currency)) {
      if (op === 'add_stat') this.lacksFunds(s, name, -Number(row.amount), -value);
      fail('invalid_arguments', `Set ${name} to a non-negative balance`);
    }
    const settled = makeStat(name, max !== undefined && typeof value === 'number' ? clamp(value, 0, max) : value, max);
    if (!old) {
      limit(s.stats.length + 1, LIMITS.stats, 'stats');
      s.stats.push(settled);
    } else s.stats[i] = settled;
    this.change(s, name, before, statText(settled), settled.value !== value);
  }
  apply({ row: r, op, sheet: s, other, name, qty }: ReturnType<typeof prepareBatch>[number]) {
    if (!this.m.sheets.includes(s) || (other && !this.m.sheets.includes(other))) fail('invalid_arguments', 'Do not use a sheet after deleting it in this batch');
    switch (op) {
      case 'set_stat': case 'add_stat': case 'remove_stat': return this.stat(s, op, name, r);
      case 'add_item': return this.put(s, name, qty, r.text === undefined ? undefined : text(r.text, 'item notes', 200, true));
      case 'remove_item': this.take(s, name, qty); return;
      case 'equip': case 'unequip': {
        const item = s.items[hasName(s.items, name)];
        if (!item) fail('unknown_item', `${op} requires an existing item named ${name} on ${sheetLabel(s)}`);
        const before = itemText(item);
        item.equipped = op === 'equip';
        this.change(s, `item:${item.name}`, before, itemText(item));
        return;
      }
      case 'give': {
        const to = other!, stat = s.stats[hasName(s.stats, name)];
        if (fold(name) === fold(this.currency) || (typeof stat?.value === 'number' && stat.max === undefined)) {
          this.counter(s, stat?.name ?? name, -qty);
          this.counter(to, stat?.name ?? name, qty);
        } else this.receive(to, this.take(s, name, qty, true), qty);
        return;
      }
      case 'buy': case 'sell': {
        const price = integer(r.price, 'price', 0), currency = text(r.currency ?? this.currency, 'currency', 60);
        const buyer = op === 'buy' ? s : other!, seller = op === 'sell' ? s : other!;
        this.counter(buyer, currency, -price);
        const item = this.take(seller, name, qty, true);
        this.counter(seller, currency, price);
        this.receive(buyer, item, qty);
        return;
      }
      case 'add_ability': case 'remove_ability': {
        const i = hasName(s.abilities, name), prev = s.abilities[i];
        if (op === 'remove_ability' && !prev) fail('unknown_ability', `remove_ability requires an existing ability named ${name} on ${sheetLabel(s)}`);
        const next = op === 'add_ability' ? text(r.text, 'ability text', 300, true) : null;
        this.change(s, `ability:${prev?.name ?? name}`, prev?.text ?? null, next);
        if (next === null) s.abilities.splice(i, 1);
        else if (prev) prev.text = next;
        else { limit(s.abilities.length + 1, LIMITS.abilities, 'abilities'); s.abilities.push({ name, text: next }); }
        return;
      }
      case 'add_condition': case 'remove_condition': {
        const i = hasName(s.conditions, name), prev = s.conditions[i];
        if (op === 'remove_condition' && !prev) fail('unknown_condition', `remove_condition requires an existing condition named ${name} on ${sheetLabel(s)}`);
        const condition = { name: prev?.name ?? name, ...(r.note === undefined ? {} : { note: text(r.note, 'condition note', 200, true) }) };
        this.change(s, `condition:${condition.name}`, prev ? prev.note || 'present' : null,
          op === 'remove_condition' ? null : condition.note || 'present');
        if (op === 'remove_condition') s.conditions.splice(i, 1);
        else if (prev) s.conditions[i] = condition;
        else { limit(s.conditions.length + 1, LIMITS.conditions, 'conditions'); s.conditions.push(condition); }
        return;
      }
      case 'set_notes': {
        const next = text(r.text, 'notes', 600, true);
        this.change(s, 'notes', s.notes, next);
        s.notes = next;
        return;
      }
      case 'set_status': {
        const status = choice(r.status, 'status', SHEET_STATUSES);
        if (s.kind === 'protagonist' && status !== 'active') fail('protected', 'The protagonist must stay active');
        this.change(s, 'status', s.status, status);
        s.status = status;
        if (s.castId) this.presence.set(s.castId, status === 'active');
        return;
      }
      case 'delete':
        if (s.kind !== 'creature') fail('not_deletable', `Only a temporary creature may be deleted; archive ${s.name} instead`);
        this.log(s).deleted = true;
        this.m.sheets.splice(this.m.sheets.indexOf(s), 1);
    }
  }
}

export function editBatch(m: Mechanics, confirmed: Mechanics, args: Obj, currency: string, env: EditEnvironment, ledger: readonly MechReceipt[]) {
  const rows = prepareBatch(m, args, currency, ledger), b = new Batch(m, confirmed, currency), at = editTime(m, env);
  for (const [i, op] of rows.entries()) atOp(i, op.row, () => b.apply(op));
  const changes = [...b.changes.values()];
  for (const c of changes) {
    const s = m.sheets.find((s) => s.id === c.sheetId);
    if (s && c.changes.some((f) => f.before !== f.after)) { s.rev++; s.updatedAt = at; }
  }
  const lines = changes.map((c) => `${c.name} (${c.sheetId}): ` + [
    ...c.changes.map((f) => `${f.field} ${f.before ?? 'none'} -> ${f.after ?? 'none'}${f.clamped ? ' (clamped)' : ''}`),
    ...(c.deleted ? ['deleted'] : []),
  ].join('; '));
  return { changes, lines, presence: Object.fromEntries(b.presence) };
}
