import type { MechReceipt } from '../core/types.ts';

export type Fact = readonly [label: string, value: string];

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function readableValue(text: string): string {
  const start = text.trimStart();
  return /^(?:\{\s*["}]|\[\s*\{|```\s*json\b)/i.test(start) ? 'Structured text in Inspector' : text;
}

export function fieldLabel(field: string): string {
  return field.replace(/^(item|condition|ability):/, (_, kind: string) => `${capitalize(kind)}: `)
    .replace(/^(notes|status)$/, capitalize);
}

// These are snapshots in the app's plain-text render format, not a source of before/after changes.
// Keep free text (including semicolons and line breaks) together; never decode function arguments.
function labeledLines(lines: string[], allowed: readonly string[]): Fact[] | undefined {
  const rows: [string, string][] = [];
  for (const line of lines) {
    const key = allowed.find((k) => line.startsWith(`${k}: `));
    if (key) rows.push([key, line.slice(key.length + 2)]);
    else if (rows.length) rows[rows.length - 1]![1] += `\n${line}`;
    else return undefined;
  }
  return rows;
}

export function sheetSnapshot(r: MechReceipt) {
  const prefix = `ok ${r.tool}\n### `;
  if (!r.result.startsWith(prefix)) return;
  const [header, ...lines] = r.result.slice(prefix.length).split('\n');
  const match = /^(.+) \(sh_[\w-]+\) - (protagonist|companion|npc|monster|creature), (active|absent|archived)$/.exec(header!);
  if (!match) return;
  const fields = labeledLines(lines, ['Aliases', 'Stats', 'Items', 'Abilities', 'Conditions', 'Notes']);
  if (!fields) return;
  const rows: Fact[] = [['Kind', match[2] === 'npc' ? 'NPC' : capitalize(match[2]!)], ['Status', capitalize(match[3]!)], ...fields];
  return { name: match[1]!, rows };
}

export function readSheetName(r: MechReceipt): string | undefined {
  return /^Read (.+) \(sh_[\w-]+\); no changes\.$/s.exec(r.lines[0] ?? '')?.[1];
}

export function journalFacts(r: MechReceipt): Fact[] | undefined {
  const entry = r.lines[0];
  if (entry === 'Journal: empty.') return [];
  if (!entry?.startsWith('Journal:\n')) return;
  const rows = labeledLines(entry.split('\n').slice(1), ['Situation', 'Objectives', 'Quest']);
  if (!rows?.length) return;
  return rows.map(([key, text]) => [key, key === 'Quest'
    ? text.replace(/ \(q_[\w-]+\) - (active|done|failed|dropped)(?=:|$)/, ' — $1') : text]);
}

export function rejectionReason(code?: string): string {
  switch (code) {
    case 'unknown_function': return 'This function was not available.';
    case 'invalid_json': case 'invalid_arguments': return 'The function received invalid input.';
    case 'call_limit': case 'turn_limit': return 'The function call limit was reached.';
    case 'late_call': return 'The narrator called it after writing the passage, so it did not run. The next reply gets another chance to apply it.';
    case 'not_applied': return 'Nothing was saved.';
    case 'read_first': return 'The narrator had to read the entry before changing it.';
    case 'unavailable': return 'That entry or character was not available.';
    case 'ambiguous': return 'The name could mean more than one character.';
    case 'insufficient_funds': return 'Insufficient funds.';
    case 'insufficient_items': return 'Not enough items were available.';
    case 'double_charge': return 'The same trade would charge a stat twice.';
    case 'not_deletable': return 'Only a temporary creature can be deleted.';
    default: return code && /^[a-z][a-z0-9_]{0,63}$/.test(code)
      ? `${capitalize(code.replaceAll('_', ' '))}.` : 'No reason was recorded.';
  }
}
