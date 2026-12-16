import type { CodexEntry, Turn } from './types.ts';

/** Keyword lore: unpinned codex entries with trigger words ride along with the message that mentions them. */
export const MAX_KEYS = 20;
export const KEY_MAX = 60;
/** At most this many entries join one message; the earliest mentions win. */
export const MAX_LORE_PER_TURN = 6;

/** Trigger words as typed: one line each, no control characters, duplicates (ignoring case) dropped. */
export function cleanKeys(v: unknown): string[] {
  const list = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of list) {
    if (typeof x !== 'string') continue;
    const key = x.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, KEY_MAX);
    if (!key || seen.has(key.toLowerCase())) continue;
    seen.add(key.toLowerCase());
    out.push(key);
    if (out.length >= MAX_KEYS) break;
  }
  return out;
}

/** Scripts written with spaces between words get whole-word matching; others (Japanese, Chinese…) match anywhere. */
const WORDY = /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{N}_]/u;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Strips combining diacritics from Latin letters so e.g. "Jose" matches "José" without distorting non-Latin scripts. */
function foldLatin(s: string): string {
  return s.replace(/\p{Script=Latin}\p{Mn}*/gu, (seg) => seg.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
}

function keyPattern(key: string): RegExp {
  const start = WORDY.test(key[0]!) ? '(?<![\\p{L}\\p{N}_])' : '';
  const end = WORDY.test(key.at(-1)!) ? '(?![\\p{L}\\p{N}_])' : '';
  return new RegExp(`${start}${escape(key)}${end}`, 'iu');
}

/** Position of the first mention of any of the entry's keys in the text, or -1. */
export function firstMention(entry: Pick<CodexEntry, 'keywords'>, text: string): number {
  const foldedText = foldLatin(text);
  let best = -1;
  for (const rawKey of entry.keywords ?? []) {
    const key = foldLatin(rawKey);
    if (!key) continue;
    const at = foldedText.search(keyPattern(key));
    if (at >= 0 && (best < 0 || at < best)) best = at;
  }
  return best;
}

/** The exact text an entry contributes. Stored on the turn, so the history it joins stays byte-identical. */
export function loreBlock(e: Pick<CodexEntry, 'title' | 'content'>): string {
  return `### ${e.title}\n${e.content.trim()}`;
}

/** How a turn's lore is written in its user message, ahead of the player's text. */
export function renderLore(blocks: readonly string[] | undefined): string {
  return blocks?.length ? `[Codex reference]\n${blocks.join('\n\n')}` : '';
}

/**
 * Entries to attach to the next message: unpinned entries with keys mentioned in `scan`, whose current text is not
 * already in the history being sent. An entry whose turn leaves the context (history limit, chapter) or whose text
 * changed is sent again on its next mention; until then it stays in the cached prefix and is never repeated.
 */
export function triggeredLore(codex: readonly CodexEntry[], history: readonly Turn[], scan: string): string[] {
  if (!scan.trim()) return [];
  const inContext = new Set(history.flatMap((t) => t.lore ?? []));
  return codex
    .filter((e) => !e.pinned && e.revealed && e.keywords?.length && e.content.trim())
    .map((e) => ({ block: loreBlock(e), at: firstMention(e, scan) }))
    .filter((x) => x.at >= 0 && !inContext.has(x.block))
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_LORE_PER_TURN)
    .map((x) => x.block);
}
