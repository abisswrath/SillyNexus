import { expandMacros } from './macros.ts';
import type { CodexEdit, CodexEntry, Turn } from './types.ts';

/*
 * Keyword lore: unpinned codex entries with trigger words ride along with the message that mentions them. All of them do:
 * the Codex has no limit on entries, on words or on how many join one message. Only the model's context bounds it.
 */

/** Trigger words as typed: one line each, no control characters, duplicates (ignoring case) dropped. */
export function cleanKeys(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    if (typeof x !== 'string') continue;
    const key = x.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!key || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    out.push(key);
  }
  return out;
}

/** Scripts written with spaces between words get whole-word matching; others (Japanese, Chinese…) match anywhere. */
const WORDY = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]/u;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Strips combining diacritics from Latin letters so e.g. "Jose" matches "José" without distorting non-Latin scripts. */
function foldLatin(s: string): string {
  if (!/[^\x00-\x7f]/.test(s)) return s;
  return s.replace(/\p{Script=Latin}\p{Mn}*/gu, (seg) => seg.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
}

function keyPattern(key: string): RegExp {
  const start = WORDY.test(key[0]!) ? '(?<![\\p{L}\\p{N}_])' : '';
  const end = WORDY.test(key.at(-1)!) ? '(?![\\p{L}\\p{N}_])' : '';
  return new RegExp(`${start}${escape(key)}${end}`, 'iu');
}

/** A word matches in any case. A pattern is a name that is an ordinary word too. */
export type MentionKey = string | RegExp;

/** "Will" or "Rose" as a name: with its capital inside a sentence, when someone is called by it, or before a possession. */
export function properKey(word: string): RegExp {
  const name = `${escape(foldLatin(word.charAt(0).toUpperCase() + word.slice(1)))}(?![\\p{L}\\p{N}_])`;
  return new RegExp(`(?<=[\\p{L}\\p{N},;]['’"”»)*_]*[^\\S\\n]+[*_(]*)${name}|(?<![\\p{L}\\p{N}_])${name}(?=['’]s\\b|[,!?])`, 'u');
}

/** The same for any two letters that a search without case takes as one. */
const anyCase = (s: string) => s.toLowerCase().toUpperCase();

/** Reuse a passage's normalized text across the roster, never across requests. */
export function mentionFinder(text: string) {
  let folded: string | undefined, plain: string | undefined;
  return (keywords?: readonly MentionKey[]): number => {
    let best = -1;
    for (const rawKey of keywords ?? []) {
      const key = typeof rawKey === 'string' ? foldLatin(rawKey) : rawKey;
      if (!key) continue;
      folded ??= foldLatin(text);
      // Most words of a large Codex are not in the text at all, and this says so much sooner than a pattern for each.
      if (typeof key === 'string' && !(plain ??= anyCase(folded)).includes(anyCase(key))) continue;
      const at = folded.search(typeof key === 'string' ? keyPattern(key) : key);
      if (at === 0) return at;
      if (at > 0 && (best < 0 || at < best)) best = at;
    }
    return best;
  };
}

/** Position of the first mention of any of the entry's keys in the text, or -1. */
export function firstMention(entry: Pick<CodexEntry, 'keywords'>, text: string): number {
  return mentionFinder(text)(entry.keywords);
}

/** Fills in `{{user}}` when a codex entry is shown or sent. */
export function resolveCodexUser(text: string, protagonistName?: string): string {
  return expandMacros(text, { user: protagonistName?.trim() });
}

/** True when any negative keyword matches the scan text (suppresses false-positive triggers). */
export function isBlockedByNegativeKeys(entry: Pick<CodexEntry, 'negativeKeywords'>, text: string): boolean {
  if (!entry.negativeKeywords?.length) return false;
  return firstMention({ keywords: entry.negativeKeywords }, text) >= 0;
}

/** The exact text an entry contributes. Stored on the turn, so the history it joins stays byte-identical. */
export function loreBlock(e: Pick<CodexEntry, 'title' | 'content'>, protagonistName?: string): string {
  const title = resolveCodexUser(e.title, protagonistName);
  const body = resolveCodexUser(e.content.trim(), protagonistName);
  return `### ${title}\n${body}`;
}

/** How a turn's lore is written in its user message, ahead of the player's text. */
export function renderLore(blocks: readonly string[] | undefined): string {
  return blocks?.length ? `[Codex reference]\n${blocks.join('\n\n')}` : '';
}

export interface TriggeredLoreResult {
  blocks: string[];
  ids: string[];
}

/**
 * Entries to attach to the next message: unpinned entries with keys mentioned in `scan`, whose current text is not
 * already in the history being sent. Honors negative keywords, one-shot `readOnce` consumption, and `unlockable`/`hiddenFromPlayer` entries.
 */
export function triggeredLoreEntries(
  codex: readonly CodexEntry[],
  history: readonly Turn[],
  scan: string,
  protagonistName?: string,
): TriggeredLoreResult {
  if (!scan.trim()) return { blocks: [], ids: [] };
  const inContext = new Set(history.flatMap((t) => t.lore ?? []));
  const find = mentionFinder(scan);
  const hits = codex
    .filter((e) => {
      if (e.pinned || !e.keywords?.length || !e.content.trim()) return false;
      if (e.readOnce && e.consumed) return false;
      return e.revealed || e.unlockable === true || e.hiddenFromPlayer === true;
    })
    .map((e) => ({ e, at: find(e.keywords) }))
    .filter(({ e, at }) => at >= 0 && find(e.negativeKeywords) < 0)
    .map(({ e, at }) => ({ id: e.id, block: loreBlock(e, protagonistName), at }))
    .filter((x) => !inContext.has(x.block))
    .sort((a, b) => a.at - b.at);
  return { blocks: hits.map((x) => x.block), ids: hits.map((x) => x.id) };
}

export function triggeredLore(codex: readonly CodexEntry[], history: readonly Turn[], scan: string, protagonistName?: string): string[] {
  return triggeredLoreEntries(codex, history, scan, protagonistName).blocks;
}

/** Applies post-turn state transitions for triggered codex entries (reveals unlockables, consumes one-shots). */
export function applyCodexTriggers(codex: readonly CodexEntry[], triggeredIds: readonly string[]): CodexEntry[] {
  if (!triggeredIds.length) return codex as CodexEntry[];
  const set = new Set(triggeredIds);
  let changed = false;
  const next = codex.map((e) => {
    if (!set.has(e.id)) return e;
    const needsReveal = e.unlockable && !e.revealed;
    const needsConsume = e.readOnce && !e.consumed;
    if (!needsReveal && !needsConsume) return e;
    changed = true;
    return {
      ...e,
      ...(needsReveal ? { revealed: true } : {}),
      ...(needsConsume ? { consumed: true } : {}),
    };
  });
  return changed ? next : (codex as CodexEntry[]);
}

/** Reads can change discovery state without changing any text. Keep only the changed values. */
export function codexEdits(before: readonly CodexEntry[], after: readonly CodexEntry[]): CodexEdit[] {
  const original = new Map(before.map(e => [e.id, e]));
  const edits: CodexEdit[] = [];
  for (const e of after) {
    const prev = original.get(e.id);
    if (!prev) continue;
    const content = prev.content !== e.content;
    if (!content && prev.revealed === e.revealed && !!prev.consumed === !!e.consumed) continue;
    const values = (entry: CodexEntry) => ({
      ...(content ? { content: entry.content } : {}), revealed: entry.revealed, consumed: !!entry.consumed,
    });
    edits.push({ id: e.id, before: values(prev), after: values(e) });
  }
  return edits;
}

/** Never overwrite a subsequent author edit, resurrect a deleted entry or rewind its permissions. */
export function replayCodexEdits(codex: CodexEntry[], edits: CodexEdit[] | undefined, forward: boolean): CodexEntry[] {
  if (!edits?.length) return codex;
  const byId = new Map(edits.map(e => [e.id, e]));
  return codex.map(entry => {
    const change = byId.get(entry.id);
    if (!change) return entry;
    const from = forward ? change.before : change.after;
    const to = forward ? change.after : change.before;
    const next = { ...entry };
    if (from.content === entry.content && to.content !== undefined) next.content = to.content;
    if (entry.unlockable && from.revealed === entry.revealed) next.revealed = to.revealed;
    if (entry.readOnce && from.consumed === !!entry.consumed) next.consumed = to.consumed;
    return next;
  });
}
