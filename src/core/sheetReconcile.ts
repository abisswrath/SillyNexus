import type { SheetChangeLog, Story, TextSheet } from './types.ts';
import type { RunRequest } from './runTurn.ts';
import { newId } from './ids.ts';
import { executeSheetUpdate, formatPassageTurn, MAX_BATCH_CHARS, sheetRequest, type SheetRunDeps } from './sheetAi.ts';
import { labelOf, MAX_HISTORY_ENTRIES, parseSheet } from './sheets.ts';
import { getProtagonistSheet, replayPanelActions } from './panelActions.ts';

/** Match the sheet editor's field identities, retaining repeated labels rather than dropping a row. */
export function sheetDifferences(before: string, after: string) {
  const fields = new Map<string, { section: string; before: string[]; after: string[] }>();
  const order = new Map<string, number>();
  for (const side of ['before', 'after'] as const) {
    for (const section of parseSheet(side === 'before' ? before : after)) {
      if (!order.has(section.title)) order.set(section.title, order.size);
      for (const line of section.lines) {
        const key = `${section.key}\n${labelOf(line)}`;
        let row = fields.get(key);
        if (!row) {
          row = { section: section.title, before: [], after: [] };
          fields.set(key, row);
        }
        row[side].push(line);
      }
    }
  }
  return Array.from(fields.values(), row => ({
    section: row.section, before: row.before.join('\n'), after: row.after.join('\n'),
  })).filter(row => row.before !== row.after)
    .sort((a, b) => (order.get(a.section) ?? order.size) - (order.get(b.section) ?? order.size));
}

/** The selected replies are still available even when chapters replace them in the narrator's context. */
export function reconciliationPages(story: Story): string[] {
  const pages: string[] = [];
  let page = '';
  for (const [i, turn] of story.turns.entries()) {
    let text = formatPassageTurn(turn, i + 1);
    if (turn.panelSummary) text += `\nALREADY RECORDED: ${turn.panelSummary}`;
    if (page && page.length + text.length + 2 > MAX_BATCH_CHARS) {
      pages.push(page);
      page = '';
    }
    while (text.length > MAX_BATCH_CHARS) {
      const space = text.lastIndexOf(' ', MAX_BATCH_CHARS);
      const cut = space > MAX_BATCH_CHARS / 2 ? space : MAX_BATCH_CHARS;
      pages.push(text.slice(0, cut));
      text = `[Turn ${i + 1} continued]\n${text.slice(cut)}`;
    }
    page += (page ? '\n\n' : '') + text;
  }
  if (page) pages.push(page);
  return pages;
}

export interface SheetReconciliation {
  sheets: TextSheet[];
  changes: SheetChangeLog[];
  skipped: string[];
}

export type ReconcileResult =
  | { ok: true; preview: SheetReconciliation }
  | { ok: false; error: string };

export async function reconcileSheets(story: Story, endpoint: string, deps: SheetRunDeps & {
  signal: AbortSignal;
  onProgress: (page: number, total: number) => void;
  onRequest: (request: RunRequest) => void;
}): Promise<ReconcileResult> {
  const st = story.sheets;
  if (!st?.settings.enabled || !story.turns.length) return { ok: false, error: 'Enable sheets and begin the story first.' };
  if (st.settings.updates === 'direct') return { ok: false, error: 'Direct editing does not use Sheet AI. Choose a Sheet AI mode to reconcile.' };
  if (story.turns.some(t => t.sheetUpdate?.status === 'review')) {
    return { ok: false, error: 'Apply or discard the pending sheet review before reconciling.' };
  }
  const pages = reconciliationPages(story);
  let sheets = st.list;
  const skipped: string[] = [];
  for (const [i, passage] of pages.entries()) {
    deps.onProgress(i + 1, pages.length);
    const result = await executeSheetUpdate({ ...story, sheets: { ...st, list: sheets } }, 0, 0, endpoint, deps, {
      signal: deps.signal, task: { kind: 'reconcile', passage },
    });
    const request = sheetRequest(result);
    if (request) deps.onRequest(request);
    if (deps.signal.aborted || result.aborted) return { ok: false, error: 'Reconciliation stopped. No sheets were changed.' };
    if (!result.applied || result.record.status === 'failed') {
      return { ok: false, error: `Pass ${i + 1} of ${pages.length}: ${result.record.error ?? 'Invalid sheet reply.'} No sheets were changed.` };
    }
    const { proposed, changes, rejected } = result.applied;
    for (const c of changes) if (c.result === 'locked') skipped.push(`${c.sheetName}: locked · ${c.before ?? c.after ?? c.section ?? 'field'}`);
    for (const r of rejected) skipped.push(`${r.why}: ${r.line}`);
    sheets = proposed;
  }
  // Keep one reversible correction per changed sheet, never the provisional states between pages.
  const originals = new Map(st.list.map(s => [s.id, s]));
  const changes: SheetChangeLog[] = [];
  sheets = sheets.map(sheet => {
    const before = originals.get(sheet.id);
    if (before?.text === sheet.text) return before;
    changes.push({
      id: newId('sc'), at: Date.now(), sheetId: sheet.id, sheetName: sheet.name, by: 'ai',
      result: before ? 'reconciled' : 'created', before: before?.text, after: sheet.text,
    });
    return sheet;
  });
  return { ok: true, preview: { sheets, changes, skipped } };
}

export function applyReconciliation(story: Story, preview: SheetReconciliation): Story {
  const st = story.sheets;
  if (!st?.settings.enabled) throw new Error('Character sheets are no longer enabled.');
  const current = { ...story, sheets: { ...st, list: preview.sheets } };
  const hero = getProtagonistSheet(current);
  if (hero && st.pendingActions.length && replayPanelActions(hero.sheet.text, st.pendingActions).droppedNotices.length) {
    throw new Error('These corrections conflict with pending panel actions. Undo or send those actions, then reconcile again.');
  }
  const last = story.turns.at(-1);
  const turns = last?.swipes?.length ? story.turns.map(t => t === last ? {
    ...t,
    swipes: t.swipes?.map((sw, i) => i === (t.swipeIndex ?? 0) ? {
      ...sw, sheetUpdate: { ...(sw.sheetUpdate ?? { changes: [], rejected: [] }), status: 'updated' as const, sheets: preview.sheets },
    } : sw),
  } : t) : story.turns;
  return {
    ...current, turns,
    sheets: {
      ...current.sheets, readToTurn: turns.length, manualFixes: [],
      history: [...st.history, ...preview.changes].slice(-MAX_HISTORY_ENTRIES),
    },
    updatedAt: Date.now(),
  };
}
