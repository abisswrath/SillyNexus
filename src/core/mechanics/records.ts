import { MECH_TOOLS, NARRATOR_TOOLS } from '../types.ts';
import type { DiceResult, MechReceipt, SheetChangeSet, SheetFieldChange } from '../types.ts';
import { isObj, MechanicsError, NUMBER_LIMIT, type Obj } from './common.ts';
import { parseNotation } from './dice.ts';
import { MAX_ARGS_BYTES, MAX_RECEIPTS, operationKey, ReceiptLimitError } from './ledger.ts';
import { CUSTOM_TOOL_NAME_RE } from './custom.ts';
import { sheetId } from './parse.ts';

const bounded = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const seq = (v: unknown): v is string => typeof v === 'string' && /^[1-9]\d{0,8}$/.test(v);
function roll(v: unknown): DiceResult | null {
  if (!isObj(v) || !bounded(v.check, 300) || !v.check.trim() || !bounded(v.notation, 100)) return null;
  const p = parseNotation(v.notation);
  if (!p || !Array.isArray(v.faces) || v.faces.length !== p.count || !v.faces.every((f) => int(f, 1, p.sides))
    || !int(v.modifier, -NUMBER_LIMIT + p.bonus, NUMBER_LIMIT + p.bonus)) return null;
  const faces: number[] = [...v.faces];
  const kept = p.mode ? [...faces].sort((a, b) => p.mode === 'kh' ? b - a : a - b).slice(0, p.keep) : undefined;
  if (kept ? !Array.isArray(v.kept) || v.kept.length !== kept.length || !v.kept.every((f, i) => f === kept[i]) : v.kept !== undefined) return null;
  const total = (kept ?? faces).reduce((a, b) => a + b, v.modifier);
  if (total !== v.total || (v.sheetId !== undefined && v.sheetId !== null && !sheetId(v.sheetId))) return null;
  if (v.target === null) {
    if (v.success !== null || v.margin !== null) return null;
  } else if (!int(v.target, -NUMBER_LIMIT, NUMBER_LIMIT) || typeof v.margin !== 'number' || Math.abs(v.margin) !== Math.abs(total - v.target)
    || v.success !== (v.margin >= 0)) return null;
  return { check: v.check, notation: v.notation, faces, ...(kept ? { kept } : {}), modifier: v.modifier, total,
    target: v.target, success: v.success as boolean | null, margin: v.margin as number | null,
    ...(v.sheetId !== undefined ? { sheetId: v.sheetId } : {}) };
}
export function parseRolls(v: unknown): DiceResult[] | undefined {
  return Array.isArray(v) ? v.map(roll).filter((r) => r !== null) : undefined;
}
const targetId = (v: unknown): v is string =>
  sheetId(v) || (typeof v === 'string' && /^cs_[\w-]{1,61}$/.test(v));

function changes(v: unknown): SheetChangeSet | null {
  if (!isObj(v) || !targetId(v.sheetId) || !bounded(v.name, 140) || !Array.isArray(v.changes) || v.changes.length > 64) return null;
  const fields: SheetFieldChange[] = [];
  for (const f of v.changes) {
    if (!isObj(f) || !bounded(f.field, 160) || (f.before !== null && !bounded(f.before, 4096)) || (f.after !== null && !bounded(f.after, 4096))) return null;
    fields.push({ field: f.field, before: f.before, after: f.after, ...(f.clamped === true ? { clamped: true } : {}) });
  }
  return { sheetId: v.sheetId, name: v.name, changes: fields, ...(v.created === true ? { created: true } : {}), ...(v.deleted === true ? { deleted: true } : {}) };
}
function receipt(v: unknown, auditLimit: number, customTools?: ReadonlySet<string>): MechReceipt | null {
  // Raw provider diagnostics, including rejected oversize arguments, are historical evidence, not inputs to execute.
  // Allow built-in MECH_TOOLS and custom functions declared by this story (including disabled ones) so saved custom receipts survive reload while rejecting invented provider tools.
  const knownTool = isObj(v) && typeof v.tool === 'string'
    && (MECH_TOOLS.some((name) => name === v.tool) || NARRATOR_TOOLS.some(name => name === v.tool)
      || (!!customTools?.has(v.tool) && CUSTOM_TOOL_NAME_RE.test(v.tool)));
  const codex = isObj(v) && v.tool === 'update_codex';
  if (!isObj(v) || !seq(v.id) || !bounded(v.tool, auditLimit) || typeof v.ok !== 'boolean'
    || (!knownTool && (v.ok || (v.code !== 'unknown_function' && v.code !== 'call_limit' && v.code !== 'turn_limit')))
    || (v.callId !== null && !bounded(v.callId, auditLimit))
    || !int(v.round, 1, 1000000) || !bounded(v.args, v.ok && !codex ? MAX_ARGS_BYTES : auditLimit) || !bounded(v.result, auditLimit) || !bounded(v.key, codex ? auditLimit : 2 * MAX_ARGS_BYTES)
    || !Array.isArray(v.lines) || v.lines.length > 64 || !v.lines.every((l) => bounded(l, 65536))
    || (!v.ok && (!bounded(v.code, 64) || !v.code)) || (v.duplicateOf !== undefined && !seq(v.duplicateOf))) return null;
  const rolls = parseRolls(v.rolls);
  if (v.rolls !== undefined && (!Array.isArray(v.rolls) || !rolls || rolls.length !== v.rolls.length)) return null;
  if (v.changes !== undefined && (!Array.isArray(v.changes) || v.changes.length > 24)) return null;
  const cs = Array.isArray(v.changes) ? v.changes.map(changes) : undefined;
  if (cs?.some((c) => c === null)) return null;
  return { id: v.id, tool: v.tool, callId: v.callId, round: v.round, args: v.args, ok: v.ok,
    result: v.result, lines: [...v.lines], key: v.key, ...(bounded(v.code, 64) ? { code: v.code } : {}),
    ...(!v.ok && (v.failureKind === 'request' || v.failureKind === 'constraint') ? { failureKind: v.failureKind } : {}),
    ...(v.duplicateOf !== undefined ? { duplicateOf: v.duplicateOf } : {}), ...(rolls ? { rolls } : {}),
    ...(cs ? { changes: cs.filter((c) => c !== null) } : {}) };
}
export function parseReceipts(v: unknown, auditLimit: number, customTools?: ReadonlySet<string>): MechReceipt[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const result: MechReceipt[] = [], seen = new Set<string>();
  for (const e of v) {
    const r = receipt(e, auditLimit, customTools);
    if (!r || seen.has(r.id)) continue;
    if (result.length >= MAX_RECEIPTS) throw new ReceiptLimitError();
    result.push(r); seen.add(r.id);
  }
  return result;
}

type MapRef = (id: string) => string;
export function remapRoll(r: DiceResult, sheet: MapRef): DiceResult {
  return r.sheetId ? { ...r, sheetId: sheet(r.sheetId) } : r;
}
/** Remap logical references, not the raw wire arguments/result, arbitrary story text, receipt sequence or call id. */
export function remapReceipt(r: MechReceipt, sheet: MapRef, cast: MapRef): MechReceipt {
  let key = r.key;
  if (key.startsWith(`${r.tool}\n`)) {
    let a: unknown;
    try { a = JSON.parse(key.slice(r.tool.length + 1)); } catch { a = null; }
    if (isObj(a)) {
      const field = (row: Obj, k: string, map: MapRef) => { if (typeof row[k] === 'string') row[k] = map(row[k]); };
      if (r.tool === 'edit_sheets' && Array.isArray(a.ops)) {
        for (const op of a.ops) if (isObj(op)) for (const k of ['sheet', 'to', 'from']) field(op, k, sheet);
      } else if (r.tool === 'create_sheet') field(a, 'cast', cast);
      else if (r.tool === 'roll_dice' || r.tool === 'read_sheet') field(a, 'sheet', sheet);
      try { key = operationKey(r.tool, a); } catch (e) { if (!(e instanceof MechanicsError)) throw e; key = ''; }
    }
  }
  return { ...r, key, ...(r.rolls ? { rolls: r.rolls.map((v) => remapRoll(v, sheet)) } : {}),
    ...(r.changes ? { changes: r.changes.map((c) => ({ ...c, sheetId: sheet(c.sheetId) })) } : {}) };
}
