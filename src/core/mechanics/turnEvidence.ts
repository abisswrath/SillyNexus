import { MECH_TOOLS, type Mechanics, type MechReceipt } from '../types.ts';
import { fold, isObj, type Obj } from './common.ts';
import { MAX_ARGS_BYTES } from './ledger.ts';

type Effect = { kind: string; who?: string; other?: string; name?: string; status?: string; price?: number; qty?: number; currency?: string; ordinal?: number };
const word = (v: unknown) => typeof v === 'string' && v.trim() ? fold(v) : undefined;
const amount = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
function party(m: Mechanics, ref: unknown) {
  const key = word(ref);
  return key && m.sheets.find(s => [s.id, s.name, ...s.aliases].some(n => fold(n) === key))?.id;
}
function argsOf(r: MechReceipt): Obj {
  if (r.args.length > MAX_ARGS_BYTES) return {};
  try { const a: unknown = JSON.parse(r.args); return isObj(a) ? a : {}; }
  catch (e) { if (e instanceof SyntaxError) return {}; throw e; }
}
const matches = (wanted: Effect, settled: Effect) => (
  wanted.kind === settled.kind &&
  (['who', 'other', 'name', 'status', 'price', 'qty', 'currency', 'ordinal'] as const).every(k => wanted[k] === undefined || wanted[k] === settled[k])
) || (
  // Archiving a non-deletable sheet (npc/monster/companion) is the exact repair requested by `not_deletable`.
  wanted.kind === 'edit:delete' &&
  settled.kind === 'edit:set_status' &&
  settled.status === 'archived' &&
  wanted.who !== undefined &&
  wanted.who === settled.who &&
  (wanted.ordinal === undefined || wanted.ordinal === settled.ordinal)
);

/** Express both spellings of a trade from the buyer's side, independent of aliases, provider IDs or reasons. */
function effects(m: Mechanics, r: MechReceipt): Effect[] {
  const a = argsOf(r);
  const rows = Array.isArray(a.ops) ? a.ops.filter(isObj) : [];
  const ordinal = amount(a.actionOrdinal ?? 1) || undefined;
  const tool = MECH_TOOLS.some(t => t === r.tool) ? r.tool :
    Array.isArray(a.ops) ? 'edit_sheets' : typeof a.notation === 'string' ? 'roll_dice' :
    typeof a.kind === 'string' && typeof a.name === 'string' ? 'create_sheet' : r.tool;
  const trades = rows.filter(o => o.op === 'buy' || o.op === 'sell').map(o => ({
    kind: 'trade', who: party(m, o.op === 'buy' ? o.sheet : o.to), other: party(m, o.op === 'buy' ? o.from : o.sheet),
    name: word(o.name), qty: amount(o.qty ?? 1), price: amount(o.price), currency: word(o.currency ?? m.settings.currency), ordinal,
  }));
  // Keep independent non-trade operations (e.g. add_condition) alongside trades while suppressing mirror payment/stock sublegs of a trade.
  if (trades.length) {
    const tradeItems = new Set(trades.map(t => t.name).filter(Boolean));
    const tradeCurrencies = new Set(trades.map(t => t.currency).filter(Boolean));
    const extras = rows
      .filter(o => {
        if (o.op === 'buy' || o.op === 'sell') return false;
        if ((o.op === 'add_item' || o.op === 'remove_item') && tradeItems.has(word(o.name))) return false;
        if (o.op === 'add_stat' && tradeCurrencies.has(word(o.name))) return false;
        return true;
      })
      .map(o => ({
        kind: `edit:${word(o.op) ?? '?'}`, who: party(m, o.sheet), name: word(o.name), status: word(o.status), other: party(m, o.to), ordinal,
      }));
    return [...trades, ...extras];
  }
  const goods = rows.filter(o => o.op === 'add_item');
  const money = rows.filter(o => o.op === 'add_stat' && typeof o.amount === 'number' && word(o.name) === word(m.settings.currency));
  if (!r.ok && goods.length && money.some(o => Number(o.amount) < 0)) {
    const credit = money.find(o => Number(o.amount) > 0), debit = money.find(o => Number(o.amount) < 0)!;
    return goods.map(o => ({ kind: 'trade', who: party(m, o.sheet), other: party(m, credit?.sheet),
      name: word(o.name), qty: amount(o.qty ?? 1), price: amount(-Number(debit.amount)), currency: word(debit.name), ordinal }));
  }
  if (tool === 'edit_sheets' && rows.length) return rows.map(o => ({
    kind: `edit:${word(o.op) ?? '?'}`, who: party(m, o.sheet), name: word(o.name), status: word(o.status), other: party(m, o.to), ordinal,
  }));
  if (tool === 'update_journal') {
    const out: Effect[] = [];
    if (a.situation !== undefined) out.push({ kind: 'update_journal:situation', ordinal });
    if (a.objectives !== undefined) out.push({ kind: 'update_journal:objectives', ordinal });
    if (Array.isArray(a.quests)) {
      for (const q of a.quests) {
        const qo = isObj(q) ? q : null;
        out.push({ kind: 'update_journal:quest', name: word(qo?.id) ?? word(qo?.title), status: word(qo?.status), ordinal });
      }
    }
    if (out.length) return out;
  }
  return [{ kind: tool, name: word(tool === 'roll_dice' ? a.check : tool === 'create_sheet' ? a.name : undefined),
    who: party(m, a.sheet), ordinal }];
}

/** Scope is this generation, not all history on an Extend. Even an earlier resubmission must have a real receipt. */
export function unresolvedRequest(m: Mechanics, all: readonly MechReceipt[], start: number): boolean {
  const pending: Effect[] = [];
  for (const r of all.slice(start)) {
    if (r.failureKind === 'request' && r.code !== 'duplicate') {
      for (const effect of effects(m, r)) if (!pending.some(p => matches(p, effect) && matches(effect, p))) pending.push(effect);
    } else if (pending.length && (r.ok || r.failureKind === 'constraint' || r.code === 'duplicate')) {
      const source = r.duplicateOf ? all.find(p => p.ok && p.id === r.duplicateOf) : r;
      if (!source) continue;
      for (const fixed of effects(m, source)) {
        for (let i = pending.length - 1; i >= 0; i--) {
          // With unparseable args the only known intention is the function; a read is never a substitute for an edit.
          const p = pending[i]!;
          if (matches(p, fixed) || (p.kind === 'edit_sheets' && source.tool === p.kind)) pending.splice(i, 1);
        }
      }
    }
  }
  return pending.length > 0;
}

const TRADE_DIRECTION = /(?:^|[.!;]\s*|\b(?:then|and)\s+)(?:i\s+(buy|sell|purchase)|(?:(buy|sell|purchase)\s+the))\b/i;
const PAYMENT = /\b(?:count(?:s|ed)?|press(?:es|ed)?|drop(?:s|ped)?|place(?:s|d)?|slip(?:s|ped)?|put(?:s)?|slide(?:s|d)?)\b.{0,42}\b(?:coins?|marks?|gold|silver|money|payment)\b.{0,32}\b(?:into|onto|in|to)\s+(?:your|my|his|her|their)\s+(?:waiting\s+)?(?:hands?|palms?|pouch|pockets?|purse)\b|\b(?:paid|pays?)\s+(?:you|him|her|them|the (?:seller|merchant|price))\b|\b(?:you|she|he|they|i)\s+(?:have |has )?(?:bought|sold|purchased)\b|\b(?:sale|purchase|trade|deal)\s+(?:is|was)\s+(?:done|complete|completed|sealed)\b/i;
const NOT_A_CLAIM = /\b(?:if|unless|would|could|might|will|never|not|refuses?|declines?|without|before|hopes?|wishes?|offers?|promises?)\b|n['’]t\b|\?/i;

/** A deliberately narrow English omission check: explicit player trade + affirmative payment in the reply.
 * It neither charges by reading prose nor forbids negotiations, refusal, dialogue or an unaffordable attempt. */
export function unconfirmedTrade(m: Mechanics, input: string | null | undefined, narration: string, receipts: readonly MechReceipt[]): boolean {
  if (!input || input.trimStart().startsWith('[')) return false;
  const intent = TRADE_DIRECTION.exec(input);
  const account = narration.replace(/"[^"]*"|“[^”]*”/g, ' ');
  if (!intent || !account.split(/(?<=[.!?;])\s+|\n+/).some(s => {
    const paid = PAYMENT.exec(s);
    // A later aside ("her gaze never leaves the clock") doesn't negate an earlier completed payment.
    return paid && !s.trimEnd().endsWith('?') && !NOT_A_CLAIM.test(s.slice(0, paid.index + paid[0].length));
  })) return false;
  const hero = m.sheets.find(s => s.kind === 'protagonist');
  if (!hero) return false;
  const selling = (intent[1] ?? intent[2])!.toLowerCase() === 'sell';
  const clause = fold(input.slice(intent.index + intent[0].length).split(/[;.!?\n]/, 1)[0]!);
  const named = (value: string) => (` ${clause} `).includes(` ${fold(value)} `);
  const counterparty = m.sheets.find(s => s.id !== hero.id && [s.name, ...s.aliases].some(named));
  const stock = selling ? hero.items : (counterparty?.items ?? []);
  const item = [...stock].sort((a, b) => b.name.length - a.name.length).find(i => named(i.name));
  return !receipts.some(r => r.ok && r.tool === 'edit_sheets' && effects(m, r).some(e =>
    e.kind === 'trade' && (selling ? e.other : e.who) === hero.id &&
    (!counterparty || (selling ? e.who : e.other) === counterparty.id) && (!item || e.name === word(item.name))));
}
