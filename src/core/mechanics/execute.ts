import type { ChatMessage, Mechanics, MechanicsSettings, MechReceipt, MechToolName, ToolCall } from '../types.ts';
import { QUEST_STATUSES } from '../types.ts';
import { offered, validateArgs } from './catalogue.ts';
import { choice, entries, fail, integer, isObj, limit, LIMITS, MechanicsError, mint, obj, text,
  type CastRef, type EditEnvironment, type Obj } from './common.ts';
import { diceLine, draw } from './dice.ts';
import { editBatch } from './edit.ts';
import { executeCustomFunction, validateCustomArgs } from './custom.ts';
import { MAX_ARGS_BYTES, MAX_RECEIPTS, operationKey, ReceiptLimitError } from './ledger.ts';
import { renderJournal, renderSheet } from './render.ts';
import { insertSheet, resolveSheet, sheetLabel } from './sheets.ts';

export function parseArgs(raw: string): Obj {
  if (raw.length > MAX_ARGS_BYTES || new TextEncoder().encode(raw).length > MAX_ARGS_BYTES) fail('invalid_json', 'Arguments exceed 16 KB');
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { fail('invalid_json', 'Arguments must be a JSON object'); }
  return isObj(parsed) ? parsed : fail('invalid_json', 'Arguments must be a JSON object');
}
export interface CallContext extends EditEnvironment {
  receipts: readonly MechReceipt[];
  round: number;
  cast: readonly CastRef[];
  settings: MechanicsSettings;
}
interface Outcome {
  lines: string[];
  detail?: string;
  rolls?: MechReceipt['rolls'];
  changes?: MechReceipt['changes'];
  presence?: Record<string, boolean>;
}
function journal(m: Mechanics, a: Obj, env: EditEnvironment): Outcome {
  const j = m.journal ??= { situation: '', objectives: [], quests: [], rev: 0 };
  if (a.situation === undefined && a.objectives === undefined && a.quests === undefined) fail('invalid_arguments', 'Supply situation, objectives or quests');
  if (a.situation !== undefined) j.situation = text(a.situation, 'situation', 1000, true);
  if (a.objectives !== undefined) j.objectives = entries(a.objectives, 'objectives', LIMITS.objectives).map((v) => text(v, 'objective', 160));
  if (a.quests !== undefined) for (const raw of entries(a.quests, 'quests', LIMITS.quests)) {
    const v = obj(raw, 'quest'), status = choice(v.status, 'quest status', QUEST_STATUSES);
    const progress = v.progress === undefined ? undefined : text(v.progress, 'progress', 300, true);
    if (v.id !== undefined) {
      const q = j.quests.find((q) => q.id === v.id);
      if (!q) fail('unknown_quest', `No quest has id ${text(v.id, 'quest id', 64)}`);
      const title = v.title === undefined ? q.title : text(v.title, 'title', 80);
      Object.assign(q, { title, status, ...(progress !== undefined ? { progress } : {}) });
    } else {
      const title = text(v.title, 'title', 80);
      limit(j.quests.length + 1, LIMITS.quests, 'quests');
      j.quests.push({ id: mint('q', new Set(j.quests.map((q) => q.id)), env.rng), title, status, progress: progress ?? '' });
    }
  }
  j.rev++;
  return { lines: [renderJournal(j)] };
}
function apply(m: Mechanics, confirmed: Mechanics, name: MechToolName, a: Obj, ctx: CallContext, prev: readonly MechReceipt[]): Outcome {
  switch (name) {
    case 'create_sheet': {
      const s = insertSheet(m, a, a.cast, ctx.cast, 'dm', ctx, prev.flatMap((r) => r.changes?.map((c) => c.sheetId) ?? []));
      const detail = renderSheet(s);
      return { detail, lines: [`Created ${sheetLabel(s)}.\n${detail}`], changes: [{ sheetId: s.id, name: s.name, created: true, changes: [] }],
        ...(s.castId ? { presence: { [s.castId]: s.status === 'active' } } : {}) };
    }
    case 'edit_sheets': return editBatch(m, confirmed, a, ctx.settings.currency, ctx, prev);
    case 'read_sheet': {
      const s = resolveSheet(m, a.sheet);
      return { detail: renderSheet(s), lines: [`Read ${sheetLabel(s)}; no changes.`] };
    }
    case 'roll_dice': {
      const r = draw({ check: text(a.check, 'check', 300), notation: text(a.notation, 'notation', 100),
        ...(a.modifier !== undefined ? { modifier: integer(a.modifier, 'modifier') } : {}),
        ...(a.target !== undefined ? { target: integer(a.target, 'target') } : {}),
        ...(a.sheet !== undefined ? { sheetId: resolveSheet(m, a.sheet).id } : {}) }, ctx.settings, ctx.rng);
      return { rolls: [r], detail: diceLine(r), lines: [`${r.check}: ${diceLine(r)}`] };
    }
    case 'update_journal': return journal(m, a, ctx);
  }
}
/** Returns this round's receipts only. The caller supplies earlier rounds / Extends from this version, never a retry's siblings. */
export function executeCalls(m: Mechanics, calls: readonly ToolCall[], ctx: CallContext) {
  // The loop reserves room before inference. Refuse an oversized provider round before rolling or editing anything.
  if (ctx.receipts.length + calls.length > MAX_RECEIPTS) throw new ReceiptLimitError();
  let mechanics = m;
  const receipts: MechReceipt[] = [], messages: Extract<ChatMessage, { role: 'tool' }>[] = [];
  const presence = new Map<string, boolean>(), ledger = [...ctx.receipts];
  const allowed = offered(ctx.settings);
  const customFns = (m.customFunctions ?? []).filter((f) =>
    f.enabled && f.actions.length > 0 && (ctx.settings.dice !== 'off' || !f.actions.some((act) => act.kind === 'roll_dice')),
  );
  const allNames = [...allowed, ...customFns.map((f) => f.name)];
  let seq = Math.max(0, ...ledger.map((r) => Number(r.id)));
  for (const call of calls) {
    const tool = call.function.name, args = call.function.arguments;
    const r: MechReceipt = { id: String(++seq), tool, callId: call.id || null, round: ctx.round, args, ok: false, key: '', result: '', lines: [] };
    try {
      const name = allowed.find((s) => s === tool);
      const custom = name ? undefined : customFns.find((f) => f.name === tool);
      if (!name && !custom) fail('unknown_function', `Function "${tool}" is not offered; available: ${allNames.join(', ') || 'none'}`);
      const a = parseArgs(args);
      if (name) validateArgs(name, a);
      else validateCustomArgs(custom!, a);
      // Normalize built-in roll_dice sheet alias/name to its resolved sheet ID so name vs ID retries deduplicate cleanly.
      const keyArgs = name === 'roll_dice' && typeof a.sheet === 'string'
        ? (() => { try { return { ...a, sheet: resolveSheet(mechanics, a.sheet).id }; } catch { return a; } })()
        : a;
      r.key = operationKey(tool, keyArgs);
      const prev = name === 'read_sheet' ? undefined : ledger.findLast((old) => old.ok && old.key === r.key);
      if (prev) {
        r.code = 'duplicate'; r.duplicateOf = prev.id; r.failureKind = 'request';
        const tip = name === 'roll_dice' || name === 'edit_sheets' ? ' Use a different actionOrdinal only for a deliberate new occurrence.' : '';
        r.result = `error duplicate: Already applied in receipt ${prev.id}. Nothing new happened in the fiction.${tip}\nOriginal receipt (not a new result):\n${prev.result}`;
      } else {
        const copy = structuredClone(mechanics);
        const result = name
          ? apply(copy, mechanics, name, a, ctx, ledger)
          : executeCustomFunction(copy, custom!, a, ctx);
        r.lines = result.lines; r.ok = true;
        if (result.rolls) r.rolls = result.rolls;
        if (result.changes && result.changes.length) r.changes = result.changes;
        r.result = `ok ${tool}${result.rolls ? `: ${result.rolls[0]!.check}` : ''}\n${result.detail ?? r.lines.join('\n')}`;
        if (name && 'presence' in result) {
          for (const [k, v] of Object.entries(result.presence ?? {})) presence.set(k, v);
        }
        if (name !== 'read_sheet' && name !== 'roll_dice') mechanics = copy;
      }
    } catch (e) {
      if (!(e instanceof MechanicsError)) throw e;
      r.code = e.code; r.failureKind = e.kind;
      const meaning = e.kind === 'request' ? ' Nothing happened in the fiction from this request; correct it before narrating.'
        : ' The attempt could not complete; narrate the unchanged state, not a transfer.';
      r.result = `error ${e.code}${e.op ? ` in op ${e.op}` : ''}: ${e.message}. ${e.op ? 'Nothing in this call was applied.' : 'Nothing was applied.'}${meaning}`;
    }
    receipts.push(r); ledger.push(r);
    messages.push({ role: 'tool', tool_call_id: call.id, content: r.result });
  }
  return { mechanics, receipts, messages, presence: Object.fromEntries(presence) };
}
