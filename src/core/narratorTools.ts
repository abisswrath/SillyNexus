import type { ChatMessage, CodexEntry, GenerateOk, MechReceipt, NARRATOR_TOOLS, SheetUpdateRecord, Story, ToolCall, ToolSchema } from './types.ts';
import type { RunRequest } from './runTurn.ts';
import { isBlockedByNegativeKeys, resolveCodexUser } from './lore.ts';
import { fold } from './lines.ts';
import { localKeyApplies } from './endpoint.ts';
import { draw, diceLine, parseNotation } from './mechanics/dice.ts';
import { fail, integer, isObj, MechanicsError, text, type Obj } from './mechanics/common.ts';
import { MAX_ARGS_BYTES, operationKey } from './mechanics/ledger.ts';
import { executeSheetUpdate, sheetRequest, type SheetRunDeps } from './sheetAi.ts';
import { storyDirectory } from './sceneCast.ts';
import { profileMode } from './contextSettings.ts';
import { PLAYER_NAME_RE, SHEET_SECTIONS, MAX_UPDATE_LINE_CHARS } from './sheets.ts';
import { createSheet, editSheets, finalValues, readSheet, type SheetCallContext } from './sheetCalls.ts';

/** Backstops against an endless loop, not a quota: past them the narrator is asked to write, the turn is not thrown away. */
export const MAX_TOOL_ROUNDS = 12;
export const MAX_STALLED_ROUNDS = 4;
/** Below the 64 receipts a saved turn can hold. */
export const MAX_TOOL_CALLS = 60;

export const toolInstructions = (tools: readonly ToolSchema[]): string => [
  '## Functions',
  'Each answer you give is either function calls or the passage, never both. If this turn needs no function, just write the passage.',
  '1. Decide only what the calls need. Send them and stop there, without story text, plan or notes. They run at once and you are asked again with the results. A change that depends on a roll waits for its result.',
  '2. Read the results. If something was not saved, it says why. Fix that part and call again, as many times as you need.',
  '3. When nothing is left to call, write the whole passage in one go, true to the results. Keep the decisions you already made; do not plan again.',
  `Calls from earlier turns are not shown in the conversation, but they were saved.${tools.some(t => t.function.name === 'update_sheets' || t.function.name === 'sheet_ai')
    ? ' Sheets now is exact: do not check or repeat them. If an earlier passage settled something that is missing there, add it to your next call.' : ' Do not repeat them.'}`,
  'The story never mentions functions or their results.',
].join('\n');

/** The decision to call comes before the first word of prose. Without this last line some models plan the calls and then write straight away. */
export function callsFirst(tools: readonly ToolSchema[], notes = false): string {
  const has = (...names: string[]) => tools.some(t => names.includes(t.function.name));
  const reasons = [
    has('update_sheets', 'sheet_ai') ? 'changes a sheet' : '',
    has('update_codex') ? 'changes or needs a Codex entry' : '',
    has('roll_dice') ? 'needs a roll' : '',
  ].filter(Boolean);
  if (!reasons.length) return '';
  const list = reasons.length > 1 ? `${reasons.slice(0, -1).join(', ')} or ${reasons.at(-1)}` : reasons[0];
  return `[Function calls or the passage? If this turn ${list}, answer now with only the calls and do not draft the passage yet: you will write it when the results come back. If not, write the passage${notes ? ' and its <notes>' : ''} now.]`;
}

/**
 * Replay the provider's original field, not the shortened text shown in the reader. NanoGPT answers with `reasoning` but
 * ignores that field on the way back: only `reasoning_content` reaches the model.
 */
export function toolContinuation(res: GenerateOk, calls: ToolCall[], endpoint = ''): ChatMessage {
  const replay = res.replayReasoning ?? res.reasoning;
  const native = res.reasoningField === 'reasoning_content' || localKeyApplies(endpoint);
  return {
    role: 'assistant', content: res.content, tool_calls: calls,
    ...(res.reasoningDetails?.length ? { reasoning_details: res.reasoningDetails }
      : replay == null ? {} : native ? { reasoning_content: replay } : { reasoning: replay }),
  };
}

function parseObject(raw: string): Obj | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return isObj(value) ? value : typeof value === 'string' ? parseObject(value) : undefined;
  } catch { return undefined; }
}

/** Models sometimes wrap or slightly break the JSON. Recover only what has one reading. */
function readArgs(raw: string): Obj {
  if (new TextEncoder().encode(raw).length > MAX_ARGS_BYTES) fail('invalid_json', 'The arguments are over 16 KB. Split them into several calls');
  if (!raw.trim()) return {};
  const inner = raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1);
  return parseObject(raw) ?? parseObject(inner) ?? parseObject(inner.replace(/,\s*([}\]])/g, '$1'))
    ?? fail('invalid_json', 'The arguments were not valid JSON');
}

/**
 * Some providers repeat or omit call IDs, and some reject a conversation that replays malformed arguments.
 * Returns the calls to run and the same calls as they can safely travel back.
 */
export function normalizeCalls(calls: readonly ToolCall[], seen: Set<string>, round: number): { calls: ToolCall[]; wire: ToolCall[] } {
  const named = calls.map((call, i) => {
    let id = call.id.trim();
    for (let n = 0; !id || seen.has(id); n++) id = `call_${round}_${i + 1}${n ? `_${n}` : ''}`;
    seen.add(id);
    return id === call.id ? call : { ...call, id };
  });
  return {
    calls: named,
    wire: named.map(c => {
      const name = /^[A-Za-z0-9_-]{1,64}$/.test(c.function.name) ? c.function.name : 'unknown_function';
      const args = parseObject(c.function.arguments) ? c.function.arguments : '{}';
      return name === c.function.name && args === c.function.arguments ? c : { ...c, function: { name, arguments: args } };
    }),
  };
}

type ToolName = (typeof NARRATOR_TOOLS)[number];
function tool(name: ToolName, description: string, properties: Record<string, unknown>, required: string[]): ToolSchema {
  return { type: 'function', function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } } };
}
const string = (description: string) => ({ type: 'string', description });
const roll = tool('roll_dice', 'Roll dice for an uncertain action that matters. Decide the check and the target first, roll once, and accept the result.', {
  check: string('What is being tested, e.g. "Alex jumps the gap".'),
  notation: string('Dice, e.g. 1d20+3, 2d6 or 2d20kh1 (keep the highest).'),
  target: { type: 'integer', description: 'Optional. The roll succeeds if the total reaches this number.' },
  modifier: { type: 'integer', description: 'Optional. A bonus or penalty that is not already in the notation.' },
}, ['check', 'notation']);
const read = tool('read_codex', 'Read one entry of the Codex directory when its cue happens. Keep private entries secret from the characters.', {
  slug: string('The slug shown in the Codex directory.'),
  phrase: string('Instead of the slug: the exact title or cue.'),
}, []);
const write = tool('update_codex', 'Update a Codex entry marked live after something established changes it. Keep the facts that still hold.', {
  slug: string('The slug of the live entry.'),
  content: string('The full new text, or only the new passage when "replace" is used.'),
  replace: string('Optional. The exact existing passage to swap for "content".'),
}, ['slug', 'content']);
const names = (description: string) => ({ type: 'array', items: { type: 'string' }, description });
const sheet = (others: boolean) => tool('sheet_ai', 'Ask the separate Sheet AI to update sheets. Name the characters affected and say what happened to each, with final values.', {
  characters: names('Only those whose sheet changes, not witnesses.'),
  changes: string('The confirmed changes, e.g. "Iria drank the potion: HP 20/20, Potion x1 left".'),
  ...(others ? { create: names('Optional. New characters who will return and need their first sheet. Give their starting values in changes.') } : {}),
}, ['characters', 'changes']);
const line = { type: 'string', maxLength: MAX_UPDATE_LINE_CHARS, description: 'The whole row, e.g. "HP: 14/20", "Rope x2" or "Heavy Edge (Novice): 4 Focus".' };
const section = { type: 'string', enum: SHEET_SECTIONS };
const direct = tool('update_sheets', [
  'Change rows of existing character sheets: edit, add or remove. Write each row as it should read afterwards.',
  'A row is found by its name, without the value or quantity: "HP" in "HP: 14/20", "Rope" in "Rope x2", "Heavy Edge" in "Heavy Edge (Novice): 4 Focus". Writing it again replaces the old row. To rename one, remove it and add the new row in the same call.',
  'Example: {"changes":[{"character":"Iria","section":"Vitals","line":"HP: 14/20"},{"character":"Iria","section":"Inventory","line":"Rope","remove":true}]}',
  'Use final values, not differences. One call can change several characters. The reply shows what was saved and what to fix.',
].join('\n'), {
  changes: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['character', 'section', 'line'],
    properties: {
      character: string('Name as shown in Sheets now.'),
      section, line,
      remove: { type: 'boolean', description: 'true deletes the row. The name of the row is enough.' },
    },
  } },
}, ['changes']);
const createCharacter = tool('create_character_sheet', 'Start the sheet of a character who has none, when their numbers or belongings will matter again: a companion, rival, opponent or trader. Not for bystanders.', {
  character: string('Their name in the story.'),
  rows: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['section', 'line'], properties: { section, line } }, description: 'What is already established about them.' },
}, ['character', 'rows']);
const readCharacter = tool('read_character_sheet', 'See the sheet of a character who is not in Sheets now, for example before they enter or when something happens to them elsewhere.', {
  character: string('Their name.'),
}, ['character']);

/** Functions that can leave changes in the sheets. */
export const isSheetTool = (name: string) => name === 'sheet_ai' || name === 'update_sheets' || name === 'create_character_sheet';

/** No mutable story values in tool schemas. Ordinary stories and auxiliary requests send no tools. */
export function narratorCatalogue(story: Story): ToolSchema[] {
  const tools: ToolSchema[] = [];
  if (story.packs?.narratorTools) {
    tools.push(roll);
    if (story.packs.codex !== false) tools.push(read, write);
  }
  if (story.packs?.sheets !== false && story.sheets?.settings.enabled) {
    const { updates, others } = story.sheets.settings;
    if (updates === 'narrator') tools.push(sheet(others));
    if (updates === 'direct') tools.push(direct, ...(others ? [createCharacter] : []), readCharacter);
  }
  return tools;
}

function available(e: CodexEntry, scan: string): boolean {
  if (e.pinned) return e.writable;
  return !!e.callWhen?.trim() && !!(e.revealed || e.unlockable || e.hiddenFromPlayer)
    && !(e.readOnce && e.consumed) && !isBlockedByNegativeKeys(e, scan);
}

export function codexDirectory(story: Story, scan: string): string {
  if (!story.packs?.narratorTools || story.packs.codex === false) return '';
  const hero = story.cast.find(c => c.isPlayer)?.name;
  const rows = story.codex.filter(e => available(e, scan)).map(e => JSON.stringify({
    slug: e.slug, title: resolveCodexUser(e.title, hero),
    ...(e.pinned ? { pinned: true } : { callWhen: resolveCodexUser(e.callWhen!, hero) }),
    ...(e.writable ? { live: true } : {}),
    ...(e.hiddenFromPlayer ? { private: true } : {}),
  }));
  return rows.length ? `[Codex directory · cues, not events]\n${rows.join('\n')}` : '';
}

const written = (calls: readonly MechReceipt[], max: number) => {
  const lines = calls.map(r => `${r.tool} ${r.args}`).join('\n');
  return lines.length > max ? `${lines.slice(0, max)}…` : lines;
};

const WRITES = new Set(['update_sheets', 'create_character_sheet', 'sheet_ai', 'update_codex']);
/** Retry+ rewrites a reply whose changes were just undone. Say which ones, so the rewritten scene saves them again. */
export function undoneCalls(receipts: readonly MechReceipt[] = []): string {
  const rolls = receipts.filter(r => r.ok && r.tool === 'roll_dice').flatMap(r => r.lines);
  const saved = receipts.filter(r => r.ok && WRITES.has(r.tool));
  return [
    rolls.length ? `Rolls of that version, still valid unless the direction changes what was tried:\n${rolls.join('\n')}` : '',
    saved.length ? `That version had saved the changes below. They are undone now, and Sheets now shows the state before them. First send again the ones that still happen in the rewritten scene, adjusted to the direction. Then rewrite the reply.\n${written(saved, 12000)}` : '',
  ].filter(Boolean).join('\n');
}

const LATE = 'late_call';
/** Calls sent after the prose never ran. Offer them again before the next passage instead of losing the change. */
export function lateCalls(story: Story): string {
  const late = story.turns.at(-1)?.receipts?.filter(r => r.code === LATE) ?? [];
  if (!late.length) return '';
  return `[Your last reply sent these calls after the prose, so they did not run:\n${written(late, 4000)}\nIf they still hold, call them now, before writing.]`;
}

function lookup(story: Story, scan: string, ...cues: unknown[]): CodexEntry {
  const cue = cues.find((c): c is string => typeof c === 'string' && !!c.trim());
  const open = story.codex.filter(e => available(e, scan));
  const slugs = open.length ? `. Available slugs: ${open.slice(0, 40).map(e => e.slug).join(', ')}` : '. No entry is available right now';
  if (!cue) fail('invalid_arguments', `Give the slug of one entry${slugs}`);
  const key = fold(cue);
  const hero = story.cast.find(c => c.isPlayer)?.name;
  const exact = open.filter(e => fold(e.slug) === key);
  const matches = exact.length ? exact : open.filter(e => [e.title, e.callWhen ?? ''].some(s => fold(resolveCodexUser(s, hero)) === key));
  if (matches.length !== 1) fail('unavailable', `"${cue.slice(0, 200)}" is not an available entry${slugs}`);
  return matches[0]!;
}

export interface NarratorToolContext extends SheetCallContext {
  endpoint: string;
  scan: string;
  recorded?: string;
  signal?: AbortSignal;
  sheets: SheetRunDeps;
  onSheetRequest: (request: RunRequest, record: SheetUpdateRecord) => void;
  receipts: MechReceipt[];
  readIds: Set<string>;
  sheetUpdate?: SheetUpdateRecord;
  /** Sheet changes already on the working copy, across every call of this passage. */
  applied: SheetUpdateRecord['changes'];
}

/** A later failed attempt must not hide what an earlier call saved. */
function keepRecord(ctx: NarratorToolContext, next: SheetUpdateRecord): void {
  const prev = ctx.sheetUpdate;
  if (prev?.status === 'updated' && (next.status === 'failed' || next.status === 'pending')) return;
  ctx.sheetUpdate = prev?.status === 'updated' && next.status !== 'review'
    ? { ...next, status: 'updated', changes: [...prev.changes, ...next.changes], rejected: [...prev.rejected, ...next.rejected] }
    : next;
}

/** The auxiliary model gets names it can act on. A known profile without a sheet can start one; an unknown name must be listed in create. */
function auxiliaryTargets(story: Story, raw: unknown, wanted: unknown): { characters?: string[]; create: string[] } {
  const asked = new Set((Array.isArray(wanted) ? wanted : [wanted]).filter((n): n is string => typeof n === 'string').map(fold));
  const given = typeof raw === 'string' ? [raw] : raw;
  const list = Array.isArray(given) ? [...given, ...(Array.isArray(wanted) ? wanted : []).filter(n => !given.includes(n))] : given ?? (asked.size ? wanted : undefined);
  if (list === undefined) return { create: [] };
  if (!Array.isArray(list) || !list.length || list.length > 200) fail('invalid_arguments', '"characters" must list the names of those affected');
  const directory = storyDirectory(story);
  const excluded = new Set(story.sheets!.excluded.map(fold));
  const create: string[] = [];
  const characters = list.map(value => {
    const name = text(value, 'character', 120).replace(/\s*\((?:the )?protagonist\)$/i, '');
    const person = directory.resolve(name);
    if (person === null) fail('ambiguous', `"${name}" could be more than one character. Use the full name`);
    if (person?.sheets.length) return name;
    const profile = person?.character;
    if (excluded.has(fold(name)) || (profile && (excluded.has(fold(profile.name)) || excluded.has(fold(profile.id)) || profileMode(profile) === 'dormant'))
      || (!story.sheets!.settings.others && !profile?.isPlayer)) {
      fail('unavailable', `${name} has no sheet and the player does not want one. Call again without ${name}`);
    }
    if (!profile && !PLAYER_NAME_RE.test(fold(name)) && !asked.has(fold(name))) {
      fail('unavailable', `There is no sheet for "${name}". Use the exact name. If they are new and will return, add the name to create`);
    }
    if (!profile?.isPlayer) create.push(name);
    return name;
  });
  return { characters, create };
}

/** Runs on the uncommitted story copy. Calls in a batch can depend on earlier results. */
export async function executeNarratorCall(work: Story, call: ToolCall, round: number, ctx: NarratorToolContext): Promise<MechReceipt> {
  const { name, arguments: args } = call.function;
  const receipt: MechReceipt = {
    id: String(ctx.receipts.length + 1), tool: name, callId: call.id, round, args, ok: false, result: '', lines: [], key: '',
  };
  try {
    const catalogue = narratorCatalogue(work);
    if (!catalogue.some(t => t.function.name === name)) {
      fail('unknown_function', `There is no function called ${name.slice(0, 64)}. Available: ${catalogue.map(t => t.function.name).join(', ')}`);
    }
    const a = readArgs(args);
    receipt.key = operationKey(name, a);
    const duplicate = name.startsWith('read_') || name === 'update_sheets' ? undefined : ctx.receipts.find(r => r.ok && r.key === receipt.key);
    if (duplicate) {
      receipt.duplicateOf = duplicate.id;
      fail('duplicate', `Already handled. The result stands: ${duplicate.result}${name === 'roll_dice' ? ' For a different roll, name a different check' : ''}`);
    }
    switch (name) {
      case 'roll_dice': {
        const number = (v: unknown) => typeof v === 'string' && /^\s*[+-]?\d+\s*$/.test(v) ? Number(v) : v;
        const optional = (v: unknown) => v === undefined || v === null || v === '';
        const notation = text(a.notation, 'notation', 100);
        const modifier = optional(a.modifier) ? 0 : integer(number(a.modifier), 'modifier');
        const result = draw({
          check: text(a.check, 'check', 300), notation,
          ...(optional(a.target) ? {} : { target: integer(number(a.target), 'target') }),
          // Models often write the same bonus in both places. It is one bonus.
          ...(modifier && modifier !== parseNotation(notation)?.bonus ? { modifier } : {}),
        }, { target: 'atLeast' });
        receipt.rolls = [result];
        receipt.lines = [`${result.check}: ${diceLine(result)}`];
        break;
      }
      case 'read_codex': {
        const e = lookup(work, ctx.scan, a.slug, a.phrase);
        if (e.readOnce && ctx.readIds.has(e.id)) fail('unavailable', 'You already received this entry in this turn');
        ctx.readIds.add(e.id);
        const hero = work.cast.find(c => c.isPlayer)?.name;
        receipt.result = JSON.stringify({ slug: e.slug, title: resolveCodexUser(e.title, hero), content: resolveCodexUser(e.content, hero), live: e.writable });
        receipt.lines = [e.revealed && !e.hiddenFromPlayer && !e.spoiler ? `Read: ${resolveCodexUser(e.title, hero)}` : 'Codex entry read.'];
        break;
      }
      case 'update_codex': {
        const e = lookup(work, ctx.scan, a.slug);
        if (!e.writable) fail('read_only', 'This entry is not live, so it cannot be changed. Go on without it');
        if (!e.pinned && !ctx.readIds.has(e.id)) {
          ctx.readIds.add(e.id);
          fail('read_first', `Check the current text before changing it, then call again:\n${e.content}`);
        }
        const replacement = text(a.content, 'content', 20000);
        let next = replacement;
        if (typeof a.replace === 'string' && a.replace.trim()) {
          const found = e.content.split(a.replace).length - 1;
          if (found !== 1) fail('invalid_arguments', `The "replace" passage appears ${found} times in the entry; it must match exactly once. Current text:\n${e.content}`);
          next = e.content.replace(a.replace, () => replacement);
        }
        if (next.length > 20000) fail('limit_reached', 'The entry would exceed 20,000 characters. Shorten it');
        e.content = next;
        receipt.lines = [e.revealed && !e.hiddenFromPlayer && !e.spoiler
          ? `Updated: ${resolveCodexUser(e.title, work.cast.find(c => c.isPlayer)?.name)}` : 'LIVE record updated.'];
        break;
      }
      case 'read_character_sheet': {
        const { name: who, text: rows } = readSheet(work, a.character, ctx);
        receipt.result = rows;
        receipt.lines = [`Read: ${who}`];
        break;
      }
      case 'create_character_sheet':
      case 'update_sheets': {
        const r = name === 'update_sheets' ? editSheets(work, a.changes, ctx) : createSheet(work, a.character, a.rows, ctx);
        if (r.record) {
          keepRecord(ctx, r.record);
          ctx.applied.push(...r.record.changes);
          work.sheets!.list = r.record.sheets!;
        }
        receipt.result = r.text;
        receipt.lines = r.lines;
        if (r.changes.length) receipt.changes = r.changes;
        if (!r.refused) break;
        receipt.code = r.saved ? 'partial' : 'not_applied';
        if (r.saved) break;
        receipt.failureKind = 'request';
        ctx.receipts.push(receipt);
        return receipt;
      }
      case 'sheet_ai': {
        if (ctx.sheetUpdate?.status === 'review') fail('awaiting_review', 'Earlier sheet changes are waiting for the player. Write the passage now');
        const st = work.sheets!;
        const passage = text(a.changes, 'changes', 6000);
        const { characters, create } = auxiliaryTargets(work, a.characters, a.create);
        const outcome = await executeSheetUpdate(work, 0, 0, ctx.endpoint, ctx.sheets, {
          signal: ctx.signal, task: { kind: 'narrator', passage, characters, create, turnId: ctx.turnId, recorded: ctx.recorded },
        });
        const { record } = outcome;
        const request = sheetRequest(outcome);
        if (request) ctx.onSheetRequest(request, record);
        const before = st.list;
        if (record.status === 'review') record.baseSheets = before;
        keepRecord(ctx, record);
        // The auxiliary model may work on sheets the narrator must not see. Say why, never quote the rows.
        const skipped = [...record.rejected.map(r => r.why).filter(w => w !== 'character not targeted by this request'),
          ...record.changes.filter(c => c.result === 'locked').map(() => 'locked by the player')];
        const why = skipped.length ? `\n${skipped.length} ${skipped.length === 1 ? 'row was' : 'rows were'} not saved: ${[...new Set(skipped)].join('; ')}.` : '';
        if (record.status === 'failed' || record.status === 'pending') {
          fail('sheet_failed', `The Sheet AI could not save this: ${record.error ?? 'it was stopped'}${why}\nState the final values more plainly and call again, or write the passage without it`);
        }
        if (record.status === 'review') {
          receipt.lines = ['Sheet changes await player review. No changes applied.'];
          receipt.result = 'These changes remove a large part of a sheet, so the player will review them. Write the passage now.';
          break;
        }
        const changed = record.changes.filter(c => ['changed', 'created', 'removed', 'added'].includes(c.result));
        if (record.sheets) {
          st.list = record.sheets;
          ctx.applied.push(...record.changes);
          receipt.result = (finalValues(work, before, st.list, new Set(create.map(fold)), ctx.sheetScope)
            || (changed.length ? 'Saved in a sheet you do not see.' : 'Nothing changed: the sheets already matched.')) + why;
        }
        receipt.lines = [`${changed.length} ${changed.length === 1 ? 'change' : 'changes'} applied${skipped.length ? `, ${skipped.length} skipped` : ''}.`];
        if (skipped.length) receipt.code = 'partial';
        break;
      }
      default: fail('unknown_function', 'This function is not enabled');
    }
    receipt.ok = true;
    if (!receipt.result) receipt.result = receipt.lines.join('\n');
  } catch (error) {
    if (!(error instanceof MechanicsError)) throw error;
    receipt.code = error.code;
    receipt.failureKind = 'request';
    receipt.result = `Not done. ${error.message}.`.replace(/([.!?…])\.$/, '$1');
  }
  ctx.receipts.push(receipt);
  return receipt;
}

/** A call that arrived too late to run. It stays visible to the player and to the next request. */
export function lateReceipt(call: ToolCall, round: number, receipts: readonly MechReceipt[]): MechReceipt {
  return {
    id: String(receipts.length + 1), tool: call.function.name, callId: call.id, round, args: call.function.arguments, ok: false, code: LATE,
    failureKind: 'request', result: 'Not run: the call arrived after the passage.', lines: [], key: '',
  };
}
