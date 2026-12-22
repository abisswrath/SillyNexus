import type { Character, MechReceipt, SheetChangeSet, SheetUpdateRecord, Story, TextSheet } from './types.ts';
import { fold } from './lines.ts';
import { fail, isObj } from './mechanics/common.ts';
import { presentSheetIds, storyDirectory } from './sceneCast.ts';
import { profileMode } from './contextSettings.ts';
import {
  applySheetUpdate, PLAYER_NAME_RE, readDirectRows, sectionKey, sheetContextText, sheetSections,
  type DirectRowInput, type DirectSheetBlock, type SheetEditScope, type SheetOp,
} from './sheets.ts';
import { sheetDifferences } from './sheetReconcile.ts';
import { sheetEntry, sheetEntryLine } from './sheetRecords.ts';

/** Sheets this passage can edit. Grows when the narrator asks for someone who was not in Sheets now. */
export type LiveSheetScope = Omit<SheetEditScope, 'sheetIds' | 'inactiveIds'> & { sheetIds: Set<string>; inactiveIds: Set<string> };

export interface SheetCallContext {
  turnId: string;
  sheetScope?: LiveSheetScope;
  /** Doubtful requests already explained once. Sending the same thing again confirms it. */
  asked: Set<string>;
}

export interface SheetCallResult {
  record?: SheetUpdateRecord;
  /** What the narrator reads. */
  text: string;
  /** What the player reads. */
  lines: string[];
  changes: SheetChangeSet[];
  saved: number;
  refused: number;
}

type Row = Required<Pick<DirectRowInput, 'line' | 'remove'>> & { who: string; section: string };
interface Group { name: string; sheet?: TextSheet; rows: Row[] }
type Person = ReturnType<typeof storyDirectory>['people'][number];

const EXAMPLE = '{"changes":[{"character":"Name","section":"Vitals","line":"HP: 14/20"}]}';
const MAX_ROWS = 64;

/** Accept the shapes models commonly produce for the same idea; the meaning of a row is checked later. */
function readChanges(raw: unknown, character?: string): Row[] {
  let value = raw;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { /* reported below */ } }
  if (isObj(value)) value = [value];
  if (!Array.isArray(value) || !value.length) {
    fail('invalid_arguments', character ? '"rows" must list the starting rows, like {"section":"Vitals","line":"HP: 14/20"}' : `"changes" must be a list of rows, like ${EXAMPLE}`);
  }
  if (value.length > MAX_ROWS) fail('limit_reached', `Send at most ${MAX_ROWS} rows at a time. This call had ${value.length}`);
  return value.map((item, i) => {
    const text = (key: string) => isObj(item) && (typeof item[key] === 'string' || typeof item[key] === 'number') ? String(item[key]).trim() : '';
    const who = character ?? text('character');
    const line = text('line') || [text('name'), text('value')].filter(Boolean).join(': ');
    if (!who || !line) fail('invalid_arguments', `Row ${i + 1} needs "character", "section" and "line", like ${EXAMPLE}`);
    const flag = isObj(item) ? item.remove : undefined;
    return { who, line, section: text('section'), remove: flag === true || flag === 'true' };
  });
}

const REASONS: Record<string, string> = {
  locked: 'The player locked this row. Leave it as it is.',
  'field not included': 'This row is private or outside what you can edit. Leave it out.',
  'several lines match': 'Several rows match this name. Use the full name of one.',
};

function shared(work: Story, ctx: SheetCallContext) {
  const st = work.sheets, scope = ctx.sheetScope;
  if (!st || !scope || !work.prompts.sheetsTurn.trim()) fail('unavailable', 'The sheets are not shared with you in this story. Go on without them');
  const excluded = new Set(st.excluded.map(fold));
  return {
    st, scope, directory: storyDirectory(work),
    optedOut: (names: (string | null | undefined)[], profile?: Character) =>
      names.some(n => n && excluded.has(fold(n))) || (!!profile && profileMode(profile) === 'dormant'),
    editable: () => {
      const names = st.list.filter(s => scope.sheetIds.has(s.id)).map(s => s.name);
      return names.length ? ` Sheets you can edit now: ${names.join(', ')}.` : '';
    },
  };
}
const closed = (s: TextSheet) => !s.aiUpdates || s.send === 'never' || s.status === 'archived';

/** null: the name fits several characters. Headings such as "Alex (the protagonist)" are names too. */
function findPerson(directory: ReturnType<typeof storyDirectory>, raw: string): Person | null | undefined {
  const plain = raw.replace(/\s*\([^)]*\)\s*$/, '');
  const person = directory.resolve(raw) ?? (directory.resolve(raw) === null ? null : directory.resolve(plain));
  return person === undefined && PLAYER_NAME_RE.test(fold(plain))
    ? directory.people.find(p => p.character?.isPlayer || p.sheets.some(s => s.isProtagonist)) : person;
}

/** Someone outside the scene, on request. Their sheet can then be edited in this passage. */
export function readSheet(work: Story, raw: unknown, ctx: SheetCallContext): { text: string; name: string } {
  const { scope, directory, optedOut, editable } = shared(work, ctx);
  const who = typeof raw === 'string' ? raw.trim() : '';
  if (!who) fail('invalid_arguments', 'Give the name of one character');
  const person = findPerson(directory, who);
  if (person === null || (person && person.sheets.length > 1)) fail('ambiguous', `"${who}" could be more than one character. Use the full name.${editable()}`);
  const sheet = person?.sheets[0];
  if (!sheet) fail('unavailable', `${person?.character?.name ?? who} has no sheet.${editable()}`);
  if (optedOut([sheet.name, sheet.castId], person?.character) || sheet.send === 'never' || sheet.status === 'archived') {
    fail('unavailable', `The player keeps the sheet of ${sheet.name} closed to you. Go on without it`);
  }
  const visible = sheetContextText(sheet, true, scope.scan);
  if (sheet.aiUpdates) {
    scope.sheetIds.add(sheet.id);
    // What was just shown can be edited.
    scope.inactiveIds.delete(sheet.id);
  }
  return { name: sheet.name, text: `## ${sheet.name}\n${visible || '(empty)'}` };
}

/** Starting a sheet and editing one are separate requests, so a misspelt name never becomes a second character. */
export function createSheet(work: Story, raw: unknown, rows: unknown, ctx: SheetCallContext): SheetCallResult {
  const { directory } = shared(work, ctx);
  const who = typeof raw === 'string' ? raw.trim() : '';
  if (!who) fail('invalid_arguments', 'Give the name of the new character');
  const person = findPerson(directory, who);
  if (person?.sheets.length === 1) {
    const { name, text } = readSheet(work, who, ctx);
    fail('unavailable', `${name} already has a sheet. Change it with update_sheets. Current rows:\n${text}`);
  }
  return editSheets(work, readChanges(rows, who), ctx, true);
}

export function editSheets(work: Story, raw: unknown, ctx: SheetCallContext, create = false): SheetCallResult {
  const { st, scope, directory, optedOut, editable } = shared(work, ctx);
  const rows = create ? raw as Row[] : readChanges(raw);
  const call = create ? 'create_character_sheet' : 'update_sheets';
  const refused = new Map<Row, string>();
  /** One reason for everything a character was sent, instead of repeating it per row. */
  const notes = new Map<string, string>();
  const refuseAll = (group: Group, why: string) => {
    for (const row of group.rows) refused.set(row, why);
    notes.set(group.name, why);
  };
  const ask = (key: string) => {
    const seen = ctx.asked.has(key);
    ctx.asked.add(key);
    return seen;
  };
  const active = (s: TextSheet) => !scope.inactiveIds.has(s.id);

  const groups = new Map<Person | string, Group>();
  for (const row of rows) {
    const plain = row.who.replace(/\s*\([^)]*\)\s*$/, '');
    const person = findPerson(directory, row.who);
    if (person === null || (person && person.sheets.length > 1)) {
      const why = `"${row.who}" could be more than one character. Use the full name.${editable()}`;
      refused.set(row, why);
      notes.set(row.who, why);
      continue;
    }
    const id = person ?? fold(plain);
    const group = groups.get(id) ?? { name: person?.sheets[0]?.name ?? person?.character?.name ?? plain, sheet: person?.sheets[0], rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }

  const batch: DirectSheetBlock[] = [];
  const owner = new Map<SheetOp, Row>();
  const created = new Set<string>();
  for (const [id, group] of groups) {
    const { sheet } = group;
    const profile = typeof id === 'string' ? undefined : id.character;
    const off = optedOut([group.name, profile?.id, sheet?.castId], profile);
    let visible = '';
    if (sheet) {
      if (off || closed(sheet)) {
        refuseAll(group, 'The player keeps this sheet closed to you. Leave it as it is.');
        continue;
      }
      visible = sheetContextText(sheet, active(sheet), scope.scan);
      if (!scope.sheetIds.has(sheet.id)) {
        scope.sheetIds.add(sheet.id);
        // Never edit blind. Supply the rows now so the next call can be right.
        if (visible) {
          refuseAll(group, `This sheet was not in Sheets now. Here it is; check the values and send the rows again.\n${visible}`);
          continue;
        }
      }
    } else {
      const hero = !!profile?.isPlayer || PLAYER_NAME_RE.test(fold(group.name));
      if (off || (!hero && !st.settings.others) || /[\r\n]/.test(group.name) || group.name.length > 120) {
        refuseAll(group, 'This character has no sheet and the player does not want one. Leave these rows out.');
        continue;
      }
      // A profile proves who this is. An unknown name could be a typo or a one-off character.
      if (!create && !profile && !hero) {
        refuseAll(group, `There is no sheet under this name.${editable()} For a new character who will return, start one with create_character_sheet.`);
        continue;
      }
      created.add(fold(group.name));
    }

    const rowKey = (i: number) => `row:${sheet?.id ?? group.name}\n${sectionKey(group.rows[i]!.section)}\n${group.rows[i]!.line}`;
    const { ops, issues } = readDirectRows(visible, group.rows, i => ctx.asked.has(rowKey(i)));
    for (const issue of issues) {
      refused.set(group.rows[issue.row]!, issue.why);
      if (issue.confirm) ctx.asked.add(rowKey(issue.row));
    }
    const count = sheetSections(visible).reduce((n, s) => n + s.lines.length, 0);
    const removals = ops.filter(o => o.op.op === 'remove').length;
    if (sheet && count >= 6 && removals > count / 2 && !ask(`wipe:${sheet.id}`)) {
      refuseAll(group, `This removes ${removals} of ${count} rows. If that really happens, send the same call again.`);
      continue;
    }
    if (!ops.length) continue;
    for (const { row, op } of ops) owner.set(op, group.rows[row]!);
    batch.push({ name: group.name, sheetId: sheet?.id, ops: ops.map(o => o.op) });
  }

  const before = st.list;
  const result = batch.length ? applySheetUpdate(batch, before, {
    scope: { ...scope, newNames: created }, cast: work.cast, excluded: st.excluded,
    maxNew: created.size, protagonistOnlyNew: !st.settings.others, turnId: ctx.turnId,
  }) : undefined;
  for (const { line, why, op } of result?.rejected ?? []) {
    const reason = REASONS[why] ?? `${why.charAt(0).toUpperCase()}${why.slice(1)}.`;
    const row = op && owner.get(op);
    if (row) refused.set(row, reason);
    else for (const r of batch.find(b => b.name === line)?.ops ?? []) refused.set(owner.get(r)!, reason);
  }

  const applied = (result?.changes ?? []).filter(c => ['changed', 'created', 'removed', 'added', 'moved'].includes(c.result));
  const saved = applied.filter(c => c.result !== 'moved').length;
  const record: SheetUpdateRecord | undefined = result && result.status !== 'failed'
    ? { status: saved ? 'updated' : 'no_changes', changes: result.changes, rejected: [], sheets: result.sheets } : undefined;
  const after = record?.sheets ?? before;

  const said = new Set<string>();
  const problems = [...refused].flatMap(([row, why]) => {
    const shared = [...notes].find(([, note]) => note === why);
    if (!shared) return [`- ${row.who}, ${row.section || 'no section'}, "${row.line}": ${why}`];
    if (said.has(why)) return [];
    said.add(why);
    return [`- ${shared[0]}: ${why}`];
  });
  const values = saved ? finalValues(work, before, after, created, scope) : '';
  const text = [
    values || (saved ? 'Saved.' : ''),
    !saved && !refused.size ? 'Nothing to save: the sheets already have these values.' : '',
    problems.length ? `${saved ? 'Not saved' : 'Nothing was saved'}:\n${problems.join('\n')}\nCorrect these rows and call ${call} again. If they no longer apply, write the passage without them.` : '',
  ].filter(Boolean).join('\n\n');
  const changes = changeSets(applied, after);
  return {
    record, text, changes, saved, refused: refused.size,
    lines: [
      `${saved} ${saved === 1 ? 'change' : 'changes'} applied${refused.size ? `, ${refused.size} not applied` : ''}.`,
      ...problems.map(p => p.slice(2).split('\n')[0]!),
    ],
  };
}

/** Compare the same projection on both sides. Neither auxiliary-only fields nor stale values enter the continuation. */
export function finalValues(story: Story, before: readonly TextSheet[], after: readonly TextSheet[], created: ReadonlySet<string>, scope?: SheetEditScope): string {
  if (!scope || !story.prompts.sheetsTurn.trim()) return '';
  const original = new Map(before.map(s => [s.id, s]));
  const blocks: string[] = [];
  for (const s of after) {
    const old = original.get(s.id);
    if (old && (old.text === s.text || !scope.sheetIds.has(s.id))) continue;
    // Confirm requested initial rows even for a new arrival. This does not change the roster for the next turn.
    if (!old && !s.isProtagonist && !created.has(fold(s.name)) && presentSheetIds(story)?.has(s.id) === false) {
      blocks.push(`Created sheet: ${s.name}.`);
      continue;
    }
    const active = !scope.inactiveIds?.has(s.id);
    const rows = sheetDifferences(old ? sheetContextText(old, active, scope.scan) : '', sheetContextText(s, active, scope.scan));
    if (!rows.length) continue;
    const lines = rows.map(r => {
      const removed = !r.after && sheetEntry(sectionKey(r.section), r.before);
      return `${r.section} → ${r.after || `${removed ? removed.name : 'Entry'}: removed`}`;
    });
    blocks.push(`## ${s.name}${old ? '' : ' (new sheet)'}\n${lines.join('\n')}`);
  }
  return blocks.length ? `Saved. These rows replace the ones in Sheets now; every other row stays the same.\n${blocks.join('\n')}` : '';
}

/** A before/after table for the reader, without decoding the model's arguments. */
function changeSets(applied: SheetUpdateRecord['changes'], sheets: readonly TextSheet[]): NonNullable<MechReceipt['changes']> {
  const sets = new Map<string, SheetChangeSet>();
  const split = (section: string, line: string): [string, string] => {
    const entry = sheetEntry(sectionKey(section), line);
    if (!entry) return [line, ''];
    const { locked: _locked, ...row } = entry;
    if (row.section === 'Inventory') return [row.name, `${row.tag ? `[${row.tag}] ` : ''}x${row.quantity ?? 1}${row.detail ? ` - ${row.detail}` : ''}`];
    return [row.name, sheetEntryLine(row).slice(row.name.length).replace(/^\s*:?\s*/, '')];
  };
  for (const c of applied) {
    const set = sets.get(c.sheetId) ?? { sheetId: c.sheetId, name: sheets.find(s => s.id === c.sheetId)?.name ?? c.sheetName, changes: [] };
    sets.set(c.sheetId, set);
    if (c.result === 'created') {
      if (c.before === undefined) set.created = true;
      for (const s of sheetSections(c.after ?? '')) for (const line of s.lines) {
        const [field, after] = split(s.title, line);
        set.changes.push({ field, before: null, after: after || 'Yes' });
      }
      continue;
    }
    if (c.result === 'moved') {
      const [field] = split('Inventory', c.before ?? '');
      set.changes.push({ field, before: c.after === 'Inventory' ? 'Equipment' : 'Inventory', after: c.after ?? null });
      continue;
    }
    const [field, was] = c.before === undefined ? ['', null] : split(c.section ?? '', c.before);
    const [name, now] = c.after === undefined ? [field, null] : split(c.section ?? '', c.after);
    set.changes.push({ field: name || field, before: c.before === undefined ? null : was || 'Yes', after: c.after === undefined ? null : now || 'Yes' });
  }
  // A row without a colon is all name. Saved receipts accept 160 characters.
  return [...sets.values()].map(s => ({ ...s, changes: s.changes.slice(0, MAX_ROWS).map(c => (c.field.length > 160 ? { ...c, field: `${c.field.slice(0, 159)}…` } : c)) })).slice(0, 24);
}
