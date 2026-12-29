/**
 * Interactive Protagonist Panel actions (phase 3: PAN-1..21).
 * Stores base sheet + replayable PanelAction[] so Undo, net diff, and PAN-11 reconciliation
 * against background Sheet AI updates are deterministic and lossless.
 */
import { fold } from './lines.ts';
import { applySheetOps, labelOf, parseSheet, printSheet, qtyOf, replaceQty, sectionKey, sheetContent, type SheetSection } from './sheets.ts';
import { snapshotSheets } from './factory.ts';
import { render } from './prompts.ts';
import type { RunOptions, RunResult } from './runTurn.ts';
import type { PanelAction, Story } from './types.ts';

export const UNSPENT_POINTS_RE = /^(unspent points|puntos sin gastar|puntos libres|free points|stat points)$/;

const SELL_TAG_RE = /\s*\((?:to sell|for sale)\)/i;
const bare = (line: string) => line.replace(/^!\s*/, '').replace(/^[-*•]\s+/, '');
export const itemDisplayName = (line: string): string =>
  bare(line)
    .replace(/^\[[^\]]+\]\s+/, '')
    .replace(/\s+[-–—]\s+.+$/, '')
    .replace(SELL_TAG_RE, '')
    .replace(/\s*(?:\([x×]\s?\d+\)|[x×]\s?\d+)$/u, '')
    .replace(/^\d+\s?[x×]\s+/u, '')
    .trim();

const secOf = (sections: SheetSection[], key: string): SheetSection | undefined => sections.find((x) => x.key === key);

export function readUnspentPoints(sheetText: string): number {
  const attrs = secOf(parseSheet(sheetText), 'Attributes');
  const line = attrs?.lines.find((l) => UNSPENT_POINTS_RE.test(labelOf(l)));
  const m = line ? /(\d+)\s*$/.exec(line) : null;
  return m ? Number(m[1]) : 0;
}

export interface ReplayResult {
  text: string;
  validActions: PanelAction[];
  droppedNotices: string[];
}

/**
 * Replays pending panel actions on top of `baseText` (PAN-9, PAN-11).
 * Actions whose target item/points vanished from `baseText` are dropped with a human notice.
 */
export function replayPanelActions(baseText: string, actions: readonly PanelAction[]): ReplayResult {
  let sections = parseSheet(baseText);
  const validActions: PanelAction[] = [];
  const droppedNotices: string[] = [];

  const lineOf = (key: string, label: string): [SheetSection, number] | null => {
    const x = secOf(sections, key);
    if (!x) return null;
    const i = x.lines.findIndex((l) => labelOf(l) === fold(label) || fold(itemDisplayName(l)) === fold(label));
    return i >= 0 ? [x, i] : null;
  };
  // Match the primary stat number right after the attribute label (never a trailing parenthetical like `(+1 melee)`).
  const PRIMARY_NUM_RE = /^(!?\s*[^\d:(]{1,60}?\s*:?\s+)(-?\d+)/u;
  const setNum = (line: string, n: number) =>
    PRIMARY_NUM_RE.test(line) ? line.replace(PRIMARY_NUM_RE, `$1${n}`) : line.replace(/(-?\d+)(?!.*\d)/, String(n));
  const numOf = (line: string) => {
    const m = PRIMARY_NUM_RE.exec(line) ?? /(-?\d+)(?!.*\d)/.exec(line);
    return Number(m?.[m.length - 1] ?? 0);
  };

  const isLineLocked = (line: string) => /^\s*!/.test(line);

  for (const act of actions) {
    if (act.type === 'point') {
      const attr = lineOf('Attributes', act.name);
      const attrs = secOf(sections, 'Attributes');
      const pIdx = attrs ? attrs.lines.findIndex((l) => UNSPENT_POINTS_RE.test(labelOf(l))) : -1;
      if (!attr || !attrs || pIdx < 0) {
        droppedNotices.push(`${act.name} is no longer available, so that change was removed.`);
        continue;
      }
      if (attrs.locked || isLineLocked(attr[0].lines[attr[1]]!)) {
        droppedNotices.push(`${act.name} is locked and cannot be changed.`);
        continue;
      }
      const left = numOf(attrs.lines[pIdx]!);
      if (act.by > 0 && left < act.by) {
        droppedNotices.push(`Not enough unspent points for ${act.name}, so that change was removed.`);
        continue;
      }
      attr[0].lines[attr[1]] = setNum(attr[0].lines[attr[1]]!, numOf(attr[0].lines[attr[1]]!) + act.by);
      attrs.lines[pIdx] = setNum(attrs.lines[pIdx]!, Math.max(0, left - act.by));
      validActions.push(act);
      continue;
    }

    if (act.type === 'equip') {
      const invHit = lineOf('Inventory', act.item);
      if (!invHit) {
        droppedNotices.push(`${act.item} is no longer in the inventory, so that change was removed.`);
        continue;
      }
      const line = `${act.slot ? `${act.slot}: ` : ''}${act.item}`;
      const r = applySheetOps(printSheet(sections), [{ op: act.slot ? 'set' : 'add', section: 'Equipment', line }]);
      if (r.log.some((entry) => entry.result === 'locked')) {
        droppedNotices.push(`${act.slot || act.item} is locked and cannot be replaced.`);
        continue;
      }
      sections = parseSheet(r.text);
      validActions.push(act);
      continue;
    }

    if (act.type === 'unequip') {
      const eq = secOf(sections, 'Equipment');
      if (!eq || eq.locked) {
        droppedNotices.push(eq?.locked ? `Equipment is locked, so ${act.item} cannot be unequipped.` : `${act.item} is no longer equipped, so that change was removed.`);
        continue;
      }
      // Prefer an unlocked duplicate when two equipped items share the same name (F05).
      const matchFn = (l: string) => fold(itemDisplayName(bare(l).replace(/^[^:]+:\s+/, ''))) === fold(act.item);
      let i = eq.lines.findIndex((l) => !isLineLocked(l) && matchFn(l));
      if (i < 0) {
        const lockedIdx = eq.lines.findIndex(matchFn);
        droppedNotices.push(lockedIdx >= 0 ? `${act.item} is locked and cannot be unequipped.` : `${act.item} is no longer equipped, so that change was removed.`);
        continue;
      }
      const full = bare(eq.lines[i]!).replace(/^[^:]+:\s+/, '');
      eq.lines.splice(i, 1);
      let inv = secOf(sections, 'Inventory');
      if (!inv) {
        inv = { title: 'Inventory', key: 'Inventory', implicit: false, locked: false, lines: [] };
        sections.push(inv);
      }
      inv.lines.push(full);
      validActions.push(act);
      continue;
    }

    if (act.type === 'sell') {
      const invHit = lineOf('Inventory', act.item);
      if (!invHit || invHit[0].locked || isLineLocked(invHit[0].lines[invHit[1]]!)) {
        droppedNotices.push(invHit ? `${act.item} is locked and cannot be marked to sell.` : `${act.item} is no longer in the inventory, so that change was removed.`);
        continue;
      }
      const curLine = invHit[0].lines[invHit[1]]!;
      invHit[0].lines[invHit[1]] = act.on
        ? (SELL_TAG_RE.test(curLine) ? curLine : `${curLine} (to sell)`)
        : curLine.replace(SELL_TAG_RE, '');
      validActions.push(act);
      continue;
    }

    if (act.type === 'drop') {
      const inv = secOf(sections, 'Inventory');
      if (!inv || inv.locked) {
        droppedNotices.push(inv?.locked ? `Inventory is locked, so ${act.item} cannot be dropped.` : `${act.item} is no longer in the inventory, so that change was removed.`);
        continue;
      }
      const matchInv = (l: string) => fold(itemDisplayName(l)) === fold(act.item);
      const idx = inv.lines.findIndex((l) => !isLineLocked(l) && matchInv(l));
      if (idx < 0) {
        const lockedIdx = inv.lines.findIndex(matchInv);
        droppedNotices.push(lockedIdx >= 0 ? `${act.item} is locked and cannot be dropped.` : `${act.item} is no longer in the inventory, so that change was removed.`);
        continue;
      }
      const curLine = inv.lines[idx]!;
      const q = qtyOf(curLine);
      if (q !== null && q > 1) {
        inv.lines[idx] = replaceQty(curLine, q - 1);
      } else {
        inv.lines.splice(idx, 1);
      }
      validActions.push(act);
    }
  }

  return { text: printSheet(sections), validActions, droppedNotices };
}

export interface NetPanelDiff {
  points: Array<{ name: string; from: number; to: number }>;
  equip: Array<{ slot: string; item: string; instead: string }>;
  unequip: string[];
  sell: string[];
  keep: string[];
  drop: string[];
}

const DIFF_PRIMARY_NUM_RE = /^(!?\s*[^\d:(]{1,60}?\s*:?\s+)(-?\d+)/u;

/** Computes net changes between `baseText` and `playedText` (PAN-8). Doing and undoing leaves nothing. */
export function computeNetPanelDiff(baseText: string, playedText: string): NetPanelDiff {
  const x = parseSheet(baseText);
  const y = parseSheet(playedText);
  const out: NetPanelDiff = { points: [], equip: [], unequip: [], sell: [], keep: [], drop: [] };

  // Reuse the same primary-number extraction as replayPanelActions so "Strength 12 (+1 melee)" diffs 12, not +1 (F04).
  const attrVal = (secs: SheetSection[], nameFold: string): number | null => {
    const l = secOf(secs, 'Attributes')?.lines.find((m) => labelOf(m) === nameFold);
    if (!l) return null;
    const m = DIFF_PRIMARY_NUM_RE.exec(l) ?? /(-?\d+)(?!.*\d)/.exec(l);
    return m ? Number(m[m.length - 1]) : null;
  };
  for (const l of secOf(y, 'Attributes')?.lines ?? []) {
    const n = labelOf(l);
    if (UNSPENT_POINTS_RE.test(n)) continue;
    const f = attrVal(x, n);
    const t = attrVal(y, n);
    if (f !== null && t !== null && f !== t) {
      out.points.push({ name: bare(l).replace(/:?\s+-?\d+.*$/, '').trim(), from: f, to: t });
    }
  }

  const worn = (secs: SheetSection[]) =>
    (secOf(secs, 'Equipment')?.lines ?? []).map((l) => {
      const m = /^([^:]+):\s+(.+)$/.exec(bare(l));
      return { slot: m ? m[1]!.trim() : '', item: itemDisplayName(m ? m[2]! : bare(l)) };
    });
  const was = worn(x);
  const now = worn(y);

  // Match worn slots/occurrences by multiset so two identical items (e.g. two rings) keep distinct identity (F05).
  const wasRemaining = [...was];
  const addedWorn: typeof now = [];
  for (const e of now) {
    const exactIdx = wasRemaining.findIndex((w) => fold(w.slot) === fold(e.slot) && fold(w.item) === fold(e.item));
    if (exactIdx >= 0) {
      wasRemaining.splice(exactIdx, 1);
    } else {
      addedWorn.push(e);
    }
  }
  const removedWorn = wasRemaining;

  const replacedRemovedIndices = new Set<number>();
  for (const e of addedWorn) {
    const repIdx = e.slot
      ? removedWorn.findIndex((w, idx) => !replacedRemovedIndices.has(idx) && fold(w.slot) === fold(e.slot))
      : -1;
    let instead = '';
    if (repIdx >= 0) {
      replacedRemovedIndices.add(repIdx);
      instead = removedWorn[repIdx]!.item;
    }
    out.equip.push({ slot: e.slot, item: e.item, instead });
  }
  removedWorn.forEach((w, idx) => {
    if (!replacedRemovedIndices.has(idx)) out.unequip.push(w.item);
  });

  const invNames = (secs: SheetSection[]) => (secOf(secs, 'Inventory')?.lines ?? []).map(itemDisplayName);
  const invMarked = (secs: SheetSection[]) => (secOf(secs, 'Inventory')?.lines ?? []).filter((l) => SELL_TAG_RE.test(l)).map(itemDisplayName);
  const markedBefore = invMarked(x);
  const markedAfter = invMarked(y);
  const afterNames = invNames(y);

  out.sell = markedAfter.filter((n) => !markedBefore.some((b) => fold(b) === fold(n)));
  out.keep = markedBefore.filter((n) => !markedAfter.some((a) => fold(a) === fold(n)) && afterNames.some((a) => fold(a) === fold(n)));

  // Dropped: items present in base inventory (counting exact quantities) that disappeared without being equipped (F05).
  const countBag = (secs: SheetSection[]) => {
    const map = new Map<string, { name: string; qty: number }>();
    for (const l of secOf(secs, 'Inventory')?.lines ?? []) {
      const name = itemDisplayName(l);
      const k = fold(name);
      const prev = map.get(k);
      map.set(k, { name: prev?.name ?? name, qty: (prev?.qty ?? 0) + (qtyOf(l) ?? 1) });
    }
    return map;
  };
  const beforeBag = countBag(x);
  const afterBag = countBag(y);
  const equippedNowCount = new Map<string, number>();
  for (const e of out.equip) {
    const k = fold(e.item);
    equippedNowCount.set(k, (equippedNowCount.get(k) ?? 0) + 1);
  }
  for (const [k, b] of beforeBag) {
    const aQty = afterBag.get(k)?.qty ?? 0;
    const expectedDelta = equippedNowCount.get(k) ?? 0;
    const droppedQty = b.qty - expectedDelta - aQty;
    if (droppedQty > 0) out.drop.push(droppedQty > 1 ? `${b.name} x${droppedQty}` : b.name);
  }

  return out;
}

export function hasNetPanelDiff(d: NetPanelDiff): boolean {
  return d.points.length > 0 || d.equip.length > 0 || d.unequip.length > 0 || d.sell.length > 0 || d.keep.length > 0 || d.drop.length > 0;
}

/** Exact Table 8.3 & PAN-14 phrasing for `{{changes}}`. */
export function formatPanelChanges(d: NetPanelDiff): string {
  const parts: string[] = [];
  if (d.points.length) {
    const spent = d.points.reduce((n, x) => n + (x.to - x.from), 0);
    parts.push(`spends ${spent} unspent point${spent === 1 ? '' : 's'}: ${d.points.map((x) => `${x.name} ${x.from} => ${x.to}`).join(', ')}`);
  }
  for (const e of d.equip) {
    parts.push(`equips ${e.item}${e.slot ? ` (${e.slot})` : ''}${e.instead ? ` in place of ${e.instead}` : ''}`);
  }
  for (const u of d.unequip) parts.push(`unequips ${u}`);
  if (d.sell.length) parts.push(`decides to sell ${d.sell.join(', ')} when there is a chance`);
  if (d.keep.length) parts.push(`decides to keep ${d.keep.join(', ')} after all`);
  if (d.drop.length) parts.push(`gets rid of ${d.drop.join(', ')}`);
  return parts.join('; ');
}

export interface PanelPillItem {
  kind: 'point' | 'equip' | 'unequip' | 'sell' | 'keep' | 'drop';
  key: string;
  label: string;
}

/** Concise labels for the pending box & user bubble (PAN-7, PAN-18). */
export function formatPanelPills(d: NetPanelDiff): PanelPillItem[] {
  const list: PanelPillItem[] = [];
  for (const x of d.points) list.push({ kind: 'point', key: x.name, label: `${x.name} ${x.from} → ${x.to}` });
  for (const x of d.equip) list.push({ kind: 'equip', key: x.item, label: `Equip ${x.item}` });
  for (const x of d.unequip) list.push({ kind: 'unequip', key: x, label: `Unequip ${x}` });
  for (const x of d.sell) list.push({ kind: 'sell', key: x, label: `Sell ${x}` });
  for (const x of d.keep) list.push({ kind: 'keep', key: x, label: `Keep ${x}` });
  for (const x of d.drop) list.push({ kind: 'drop', key: x, label: `Drop ${x}` });
  return list;
}

/** Exact note appended to the user message and frozen forever on the Turn (PAN-12..17). */
export function buildPanelPromptNote(story: Story, heroName: string, diff: NetPanelDiff): { note: string; summary: string; pills: string } | null {
  const changes = formatPanelChanges(diff);
  if (!changes) return null;
  const name = heroName.trim() || 'The protagonist';
  const template = story.sheets?.settings.narrate !== false ? story.prompts.panelNarrated : story.prompts.panelSettled;
  const note = render(template, { name, changes }).trim();
  const pills = formatPanelPills(diff).map((p) => p.label).join(' · ');
  return { note, summary: `${name} ${changes}`, pills };
}

/** Returns a filtered PanelAction[] removing all pending actions matching one pill's kind + key. */
export function undoPanelPill(actions: readonly PanelAction[], kind: PanelPillItem['kind'], key: string): PanelAction[] {
  const k = fold(key);
  return actions.filter((a) => {
    if (kind === 'point' && a.type === 'point') return fold(a.name) !== k;
    if (kind === 'equip' && a.type === 'equip') return fold(a.item) !== k;
    if (kind === 'unequip' && a.type === 'unequip') return fold(a.item) !== k;
    if ((kind === 'sell' || kind === 'keep') && a.type === 'sell') return fold(a.item) !== k;
    if (kind === 'drop' && a.type === 'drop') return fold(a.item) !== k;
    return true;
  });
}

export function getProtagonistSheet(story: Story): { sheet: NonNullable<Story['sheets']>['list'][number]; index: number } | null {
  const list = story.sheets?.list;
  if (!list?.length) return null;
  const idx = list.findIndex((s) => s.isProtagonist);
  if (idx >= 0) return { sheet: list[idx]!, index: idx };
  const player = story.cast.find((c) => c.isPlayer);
  if (player) {
    const byCast = list.findIndex((s) => s.castId === player.id);
    if (byCast >= 0) return { sheet: list[byCast]!, index: byCast };
  }
  return null;
}

/**
 * Runs a turn on the sheet as the player left it in the panel, and tells the narrator what changed. The clicks are only used up
 * if the turn is saved. Undo then goes back to before them, not only to before the reply.
 */
export async function withPanelChanges(base: Story, run: (base: Story, options: RunOptions) => Promise<RunResult>): Promise<RunResult> {
  const st = base.sheets;
  const hero = st?.settings.enabled && st.pendingActions.length ? getProtagonistSheet(base)?.sheet : undefined;
  if (!st || !hero) return run(base, {});
  const { text } = replayPanelActions(hero.text, st.pendingActions);
  const diff = computeNetPanelDiff(hero.text, text);
  const note = hasNetPanelDiff(diff) ? buildPanelPromptNote(base, hero.name, diff) : null;
  if (!note) return run(base, {});
  const before = structuredClone(snapshotSheets(st.list));
  const list = st.list.map((sh) => (sh.id === hero.id ? { ...sh, ...sheetContent(text), updatedAt: Date.now() } : sh));
  const res = await run({ ...base, sheets: { ...st, list, pendingActions: [] } }, {
    panelNote: note.note, panelPills: note.pills || undefined, panelSummary: note.summary || undefined, preReplySheets: list,
  });
  if (!res.ok) return res;
  const turns = res.story.turns.map((t, i, all) => (i === all.length - 1 && t.snapshot ? { ...t, snapshot: { ...t.snapshot, sheets: before } } : t));
  return { ...res, story: { ...res.story, turns } };
}

export function panelSectionOrder(baseText: string): string[] {
  return parseSheet(baseText).map((s) => s.key);
}

export { sectionKey };
