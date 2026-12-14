import { visibleNarration } from '../notes.ts';
import { MAX_CHAPTER_EVIDENCE, type DiceResult, type MechReceipt, type SheetFieldChange, type Turn } from '../types.ts';
import { isObj } from './common.ts';
import { diceLine } from './dice.ts';
import { MAX_ARGS_BYTES } from './ledger.ts';

interface Fact { label: string; detail: string; ref?: string }
const fact = (label: string, detail: string): Fact => ({ label, detail });
export const factLine = (f: Fact) => `${f.ref ? `${f.ref} | ` : ''}${f.label}: ${f.detail}`;
const name = (s: string) => {
  const compact = s.replace(/\s+/g, ' ').trim();
  return compact.length > 100 ? `${compact.slice(0, 97)}...` : compact;
};
export const rollText = (r: DiceResult) => `${name(r.check)}: ${diceLine(r)}`;

// Only the operation and item of a single, normalized trade identify its *intent*.
// Never infer ownership, price, quantity or roll outcome from a request.
function tradeIntent(r: MechReceipt) {
  const prefix = 'edit_sheets\n';
  if (r.tool !== 'edit_sheets' || !r.key.startsWith(prefix) || r.key.length > 2 * MAX_ARGS_BYTES) return;
  let a: unknown;
  try { a = JSON.parse(r.key.slice(prefix.length)); } catch (e) { if (e instanceof SyntaxError) return; throw e; }
  if (!isObj(a) || !Array.isArray(a.ops) || a.ops.length !== 1) return;
  const op: unknown = a.ops[0];
  if (!isObj(op)) return;
  const kind = op.op === 'buy' ? 'purchase' : op.op === 'sell' ? 'sale' : op.op === 'give' ? 'transfer' : null;
  return kind ? { kind, item: typeof op.name === 'string' && op.name.length <= 60 ? name(op.name) : '' } : undefined;
}

function publicChange(f: SheetFieldChange): string {
  const field = name(f.field);
  if (field === 'notes') return 'notes updated';
  const value = (v: string | null) => {
    if (v === null) return 'none';
    // Item snapshots append their private description after the quantity/equipment state.
    if (field.startsWith('item:')) return /^(\d+(?: \(equipped\))?)(?: - [\s\S]*)?$/.exec(v)?.[1] ?? 'present';
    if (/^(ability|condition):/.test(field)) return 'present';
    if (/^-?\d+(?:\/\d+)?$/.test(v) || (field === 'status' && /^(active|absent|archived)$/.test(v))) return v;
    return 'set';
  };
  const before = value(f.before), after = value(f.after);
  return before === after ? `${field} updated` : `${field} ${before} -> ${after}${f.clamped ? ' (clamped)' : ''}`;
}

const action = (r: MechReceipt) => {
  switch (r.tool) {
    case 'edit_sheets': return 'sheet edit';
    case 'create_sheet': return 'sheet creation';
    case 'roll_dice': return 'roll';
    case 'read_sheet': return 'sheet lookup';
    case 'update_journal': return 'journal update';
    default: return 'call';
  }
};

/** Project typed outcomes, not provider messages, sheet dumps, free-text notes or raw arguments. */
export function receiptFacts(r: MechReceipt): Fact[] {
  if (!r.ok) {
    if (r.code === 'duplicate') return [fact('Duplicate', `${r.duplicateOf ? `receipt #${r.duplicateOf}` : 'already recorded'}; no second change`)];
    const reason = r.code && /^[a-z][a-z0-9_]{0,63}$/.test(r.code) ? r.code : 'cause unavailable';
    if (r.failureKind === 'request') return [fact('Request failure', `${action(r)} (${reason}); no world outcome`)];
    const trade = tradeIntent(r), attempt = trade ? `${trade.kind}${trade.item ? ` of ${trade.item}` : ''}` : action(r);
    return [fact(r.failureKind === 'constraint' ? 'Rejected (constraint)' : 'Not applied (unclassified)', `${attempt} (${reason}); no change`)];
  }
  if (r.tool === 'read_sheet') return [];
  if (r.tool === 'update_journal') return [fact('Confirmed journal update', 'journal changed')];
  if (r.tool === 'roll_dice') return (r.rolls ?? []).map((roll) => fact('Confirmed roll', rollText(roll)));
  const changes = r.changes ?? [];
  if (r.tool === 'create_sheet') return changes.filter((c) => c.created).map((c) => fact('Confirmed creation', name(c.name)));
  if (r.tool !== 'edit_sheets') {
    const out: Fact[] = [];
    for (const roll of r.rolls ?? []) out.push(fact(`Confirmed ${name(r.tool)} roll`, rollText(roll)));
    if (changes.length) {
      const effects = changes.flatMap((c) => {
        const fields = c.changes.filter((f) => f.before !== f.after).map(publicChange);
        return fields.length ? [{ sheet: name(c.name), fields }] : [];
      });
      if (effects.length) {
        const detail = effects.map(({ sheet, fields }) => `${sheet}: ${fields.join('; ')}`).join(' | ');
        out.push(fact(`Confirmed ${name(r.tool)}`, detail.slice(0, 600)));
      }
    } else if (!out.length && r.lines.length) {
      out.push(fact(`Confirmed ${name(r.tool)}`, name(r.lines[0]!)));
    }
    return out;
  }
  if (!changes.length) return [];
  const effects = changes.flatMap((c) => {
    const fields = c.changes.filter((f) => f.before !== f.after).map(publicChange);
    if (c.deleted) fields.push('deleted');
    return fields.length ? [{ sheet: name(c.name), fields }] : [];
  });
  if (!effects.length) return [];
  const label = `Confirmed ${tradeIntent(r)?.kind ?? 'sheet edit'}`;
  const detail = effects.map(({ sheet, fields }) => `${sheet}: ${fields.join('; ')}`).join(' | ');
  if (detail.length <= 600) return [fact(label, detail)];
  // Keep the observable changes of larger batches instead of silently truncating a field.
  return effects.flatMap(({ sheet, fields }) => fields.map((field) => fact(label, `${sheet}: ${field}`)));
}

interface Check { ref: string; key: string; success: boolean | null; total: number; target: number | null }

// Recognize only standalone “The <unique name> check succeeded/failed.” sentences.
// Keys are local to the turn for narration, or the whole block for a summary. Ambiguity is not a conflict.
function conflicts(prose: string, checks: Check[], source: 'narration' | 'summary'): Fact[] {
  if (!checks.length) return [];
  const unique = new Map<string, Check | null>(), rows: Fact[] = [];
  for (const c of checks) unique.set(c.key, unique.has(c.key) ? null : c);
  for (const sentence of prose.split(/(?<=[.!?])\s+/)) {
    const text = sentence.trim();
    const claim = /^The ([\p{L}\d][\p{L}\d '-]{0,59}) check (succeeded|failed)\.$/iu.exec(text);
    if (!claim) continue;
    const key = claim[1]!.toLowerCase(), c = unique.get(key);
    if (!c || c.target === null || c.success === null || c.success === (claim[2]!.toLowerCase() === 'succeeded')) continue;
    rows.push({ ref: c.ref, ...fact(`Conflict (${source})`, `"${text}" | App: ${c.success ? 'success' : 'failure'} (${c.total} vs ${c.target})`) });
    unique.delete(key);
  }
  return rows;
}

function bounded(rows: Fact[]): string {
  const lines = rows.map(factLine);
  if (lines.reduce((n, s) => n + 1 + s.length, -1) <= MAX_CHAPTER_EVIDENCE) return lines.join('\n');
  const omitted = (n: number) => `[${n} records omitted for space]`;
  let left = MAX_CHAPTER_EVIDENCE - omitted(lines.length).length;
  const kept = new Set<number>(), latest = new Map<string, number>();
  const take = (i: number) => {
    const cost = lines[i]!.length + 1;
    if (!kept.has(i) && cost <= left) { kept.add(i); left -= cost; }
  };
  // Keep different kinds of evidence before filling with recent repeats. Never split a fact.
  rows.forEach((f, i) => latest.set(f.label, i));
  for (const label of ['Conflict (summary)', 'Conflict (narration)', 'Rejected (constraint)', 'Request failure', 'Duplicate', ...latest.keys()]) {
    const i = latest.get(label); if (i !== undefined) take(i);
  }
  for (let i = lines.length - 1; i >= 0; i--) take(i);
  return [...lines.filter((_, i) => kept.has(i)), omitted(lines.length - kept.size)].join('\n');
}

/** Capture only the active versions, before awaiting inference. The returned closure holds no mutable turn data. */
export function captureEvidence(turns: readonly Turn[], from: number) {
  const rows: Fact[] = [], capturedChecks: Check[] = [], narrationConflicts: Fact[] = [];
  for (const [i, t] of turns.entries()) {
    const at = `Turn ${from + i + 1}`, checks: Check[] = [];
    const check = (r: DiceResult, ref: string) => {
      checks.push({ ref, key: r.check.toLowerCase(), success: r.success, total: r.total, target: r.target });
    };
    for (const [j, roll] of (t.playerRolls ?? []).entries()) {
      const ref = `${at} player ${j + 1}`;
      rows.push({ ref, ...fact('Confirmed player roll', rollText(roll)) }); check(roll, ref);
    }
    for (const r of t.receipts ?? []) {
      const ref = `${at} #${r.id}`;
      for (const f of receiptFacts(r)) rows.push({ ref, ...f });
      if (r.ok && r.rolls?.length) for (const roll of r.rolls) check(roll, ref);
    }
    for (const issue of conflicts(visibleNarration(t.narration), checks, 'narration')) { rows.push(issue); narrationConflicts.push(issue); }
    for (const c of checks) capturedChecks.push(c);
  }
  return {
    narrationConflicts: bounded(narrationConflicts),
    withSummary: (summary: string) => bounded([...rows, ...conflicts(summary, capturedChecks, 'summary')]),
  };
}
