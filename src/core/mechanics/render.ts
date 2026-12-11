import { MAX_CHAPTER_EVIDENCE, type Chapter, type DiceResult, type Journal, type Mechanics, type MechanicsSettings, type MechReceipt, type MechSheet, type Prompts } from '../types.ts';
import { factLine, receiptFacts, rollText } from './chapterEvidence.ts';
import { renderCustomStores } from './custom.ts';
import { statText } from './edit.ts';
import { sheetLabel } from './sheets.ts';

// Keep this module independent of prompts.ts, which consumes these renderers.
const fill = (template: string, vars: Record<string, string>) =>
  template.replace(/\{\{(\w+)\}\}/g, (original, key: string) => Object.hasOwn(vars, key) ? vars[key]! : original).trim();
export function renderRules(s: MechanicsSettings, prompts: Prompts): string {
  if (!s.enabled) return '';
  const dice = { off: '', dm: prompts.diceDm, rules: prompts.diceRules, player: prompts.dicePlayer }[s.dice];
  return [fill(prompts.mechanics, { rules: s.rules }), ...(s.functions ? [fill(prompts.mechanicsTools, { dice })] : [])].filter(Boolean).join('\n\n');
}
export function renderSheet(s: MechSheet): string {
  const row = (title: string, list: string[]) => list.length ? `${title}: ${list.join('; ')}` : '';
  return [`### ${sheetLabel(s)} - ${s.kind}, ${s.status}`, row('Aliases', s.aliases),
    row('Stats', s.stats.map((v) => `${v.name} ${statText(v)}`)),
    row('Items', s.items.map((v) => `${v.name} x${v.qty}${v.equipped ? ' (equipped)' : ''}${v.notes ? ` - ${v.notes}` : ''}`)),
    row('Abilities', s.abilities.map((v) => `${v.name} - ${v.text}`)),
    row('Conditions', s.conditions.map((v) => `${v.name}${v.note ? ` - ${v.note}` : ''}`)),
    s.notes ? `Notes: ${s.notes}` : ''].filter(Boolean).join('\n');
}
export function renderJournal(j?: Journal): string {
  if (!j || (!j.situation && !j.objectives.length && !j.quests.length)) return 'Journal: empty.';
  return ['Journal:', j.situation && `Situation: ${j.situation}`, j.objectives.length ? `Objectives: ${j.objectives.join('; ')}` : '',
    ...j.quests.map((q) => `Quest: ${q.title} (${q.id}) - ${q.status}${q.progress ? `: ${q.progress}` : ''}`)].filter(Boolean).join('\n');
}
export function renderSheetsBlock(m: Mechanics, prompts: Prompts): { text: string; chars: number; omitted: number } {
  if (!m.settings.enabled) return { text: '', chars: 0, omitted: 0 };
  const active = m.sheets.filter((s) => s.status === 'active').sort((a, b) =>
    Number(b.kind === 'protagonist') - Number(a.kind === 'protagonist') || b.updatedAt - a.updatedAt);
  const absent = m.sheets.filter((s) => s.status === 'absent'), archived = m.sheets.filter((s) => s.status === 'archived');
  const shown = new Map<string, string>();
  const budget = m.settings.contextBudget;
  const journalOnly = m.settings.journal ? renderJournal(m.journal) : '';
  const customBlock = renderCustomStores(m);
  const journal = [journalOnly, customBlock].filter(Boolean).join('\n\n');
  const build = (cap: number, journalText = '') => {
    let remaining = cap;
    const roster = (title: string, list: MechSheet[], kind: boolean) => {
      if (!list.length) return '';
      const n = Math.min(remaining, list.length);
      remaining -= n;
      return `${title}: ` + [...list.slice(0, n).map((s) => sheetLabel(s) + (kind ? ` - ${s.kind}` : '')),
        ...(n < list.length ? [`+${list.length - n} more`] : [])].join(', ');
    };
    const others = [roster('Omitted for space (use read_sheet)', active.filter((s) => !shown.has(s.id)), false),
      roster('Absent', absent, true), roster('Archived', archived, true)].filter(Boolean).join('\n');
    return fill(prompts.mechanicsState, { sheets: m.sheets.length ? [...shown.values()].join('\n\n') : 'No sheets yet.', others, journal: journalText })
      .replace(/\n{3,}/g, '\n\n');
  };
  for (const s of active) {
    const detail = renderSheet(s);
    if (s.kind !== 'protagonist' && detail.length > budget) continue;
    shown.set(s.id, detail);
    if (s.kind !== 'protagonist' && build(1).length > budget) shown.delete(s.id);
  }
  const result = (text: string) => ({ text, chars: text.length, omitted: active.length - shown.size });
  // Keep recoverable sheet identities ahead of a long journal. Never cut a sheet or quest mid-field.
  const entries = m.sheets.length - shown.size;
  for (let cap = Math.min(40, entries); cap >= Math.min(1, entries); cap--) {
    const text = build(cap);
    if (text.length > budget) continue;
    if (journal) {
      // Budget journal and custom stores separately so a large custom store never drops the journal's objectives.
      const candidates = [
        journal,
        ...(journalOnly && customBlock ? [`${journalOnly}\n\nCustom tables/notes: omitted for space.`] : []),
        ...(journalOnly ? [journalOnly] : []),
        ...(customBlock ? [customBlock] : []),
        'Journal: omitted for space.',
      ];
      for (const j of candidates) {
        const withJournal = build(cap, j);
        if (withJournal.length <= budget) return result(withJournal);
      }
    }
    return result(text);
  }
  // A tiny budget or oversized custom template cannot force anything except the protagonist past the limit.
  const details = [...shown.values()].join('\n\n');
  const first = active.find((s) => !shown.has(s.id)) ?? absent[0] ?? archived[0];
  const hints = first ? [
    `${first.status === 'active' ? 'Omitted for space (use read_sheet)' : first.status}: ${sheetLabel(first)}`,
    `read_sheet ${first.id}`, `read_sheet ${first.name}`, 'Use read_sheet.',
  ] : [m.sheets.length ? '' : 'No sheets yet.'];
  for (const hint of hints) {
    const compact = [details, hint].filter(Boolean).join('\n');
    if (compact.length <= budget) return result(compact);
  }
  return result(details);
}
export function renderRecord(receipts: readonly MechReceipt[] | undefined, playerRolls: readonly DiceResult[] | undefined, prompts: Prompts): string {
  const parts: string[] = [];
  const applied: string[] = [], rejected: string[] = [];
  for (const r of receipts ?? []) {
    for (const f of receiptFacts(r)) (r.ok ? applied : rejected).push(factLine({ ...f, ref: `#${r.id}` }));
  }
  if (applied.length || rejected.length) {
    parts.push(fill(prompts.mechanicsRecord, { applied: applied.join('\n') || 'none', rejected: rejected.join('\n') || 'none' }));
  }
  if (playerRolls?.length) parts.push(fill(prompts.mechanicsRolls, { rolls: playerRolls.map(rollText).join('\n') }));
  return parts.filter(Boolean).join('\n\n');
}

export function chapterAccount(chapter: Pick<Chapter, 'summary' | 'mechanicsEvidence'>, sheetsEnabled: boolean): string {
  const summary = chapter.summary.trim();
  const record = sheetsEnabled && chapter.mechanicsEvidence?.slice(0, MAX_CHAPTER_EVIDENCE).trim();
  return record ? `${summary}\n\nApp mechanics record:\n${record}` : summary;
}
