import type { Story, Turn, TurnStats } from '../core/types.ts';
import { turnStats } from '../core/actions.ts';
import { hasModelRounds } from '../core/stats.ts';
import { SYNTAX_ONLY_WORD } from '../core/markdown.ts';

/**
 * Where a gradual reveal may stop: after each word, except words that are only Markdown syntax (`>`, `###`, `-`,
 * `<t>`), which arrive with the next word. The end of the text is always the last stop.
 */
export function wordBoundaries(text: string, from = 0): number[] {
  const ends: number[] = [];
  for (const m of text.slice(from).matchAll(/(\S+)\s*/gu)) {
    if (!SYNTAX_ONLY_WORD.test(m[1]!)) ends.push(from + m.index + m[0].length);
  }
  if (!ends.length || ends[ends.length - 1]! < text.length) ends.push(text.length);
  return ends;
}

/** Stats computed only from what the provider reported on the turn. Unknown stays null. */
export function localStats(turn: Turn): TurnStats {
  const u = turn.usage;
  const lastRound = turn.rounds[turn.rounds.length - 1];
  const prompt = u?.promptTokens ?? null;
  const cached = u?.cacheReadTokens ?? null;
  return {
    rounds: turn.rounds.length,
    toolCalls: turn.rounds.length ? turn.rounds.reduce((a, r) => a + (r.toolCalls ?? 0), 0) : turn.toolEvents.length,
    contextTokens: lastRound?.usage?.promptTokens ?? (turn.rounds.length <= 1 ? prompt : null),
    promptTokens: prompt,
    completionTokens: u?.completionTokens ?? null,
    cachedTokens: cached,
    cacheRatio: cached !== null && prompt ? Math.min(1, cached / prompt) : null,
    cost: u?.cost ?? null,
    costUsd: u?.costUsd ?? null,
  };
}

/** Prefers stored stats, then the engine helper, then the local fallback (the engine may not be ready). */
export function statsOf(turn: Turn): TurnStats {
  if (turn.stats) return turn.stats;
  try {
    return turnStats(turn);
  } catch {
    return localStats(turn);
  }
}

export interface SessionTotals {
  turns: number;
  promptTokens: number | null;
  completionTokens: number | null;
  cachedTokens: number | null;
  cost: number | null;
  /** How many turns reported a cost (the total covers only these). */
  costTurns: number;
}

export { hasModelRounds as hasModelRequests };

export function sessionTotals(story: Story): SessionTotals {
  const all = story.turns.filter(hasModelRounds).map(statsOf);
  const sum = (k: 'promptTokens' | 'completionTokens' | 'cachedTokens' | 'cost') => {
    const vals = all.map((s) => s[k]).filter((v): v is number => v !== null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
  };
  return {
    turns: all.length,
    promptTokens: sum('promptTokens'),
    completionTokens: sum('completionTokens'),
    cachedTokens: sum('cachedTokens'),
    cost: sum('cost'),
    costTurns: all.filter((s) => s.cost !== null).length,
  };
}

export function fmtTokens(n: number | null): string {
  if (n === null) return 'unknown';
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString('en-US');
}

export function fmtPct(r: number | null): string {
  return r === null ? 'unknown' : `${Math.round(r * 100)}%`;
}

/** Provider-reported cost; the currency is not asserted. */
export function fmtCost(c: number | null): string {
  if (c === null) return 'unknown';
  if (c === 0) return '0';
  return c < 0.01 ? c.toPrecision(2) : c.toFixed(4);
}

/** Pretty-prints JSON text; returns the original string when it is not JSON. */
export function prettyJson(s: string): string {
  try {
    return JSON.stringify(JSON.parse(s), null, 2);
  } catch {
    return s;
  }
}

/** Positions (percent from the left) for the foreground sprites, tuned for 1–4 characters. */
export function spriteSlots(n: number): number[] {
  if (n <= 0) return [];
  const preset: Record<number, number[]> = { 1: [50], 2: [32, 68], 3: [20, 50, 80], 4: [13, 37.5, 62.5, 87] };
  if (preset[n]) return preset[n]!;
  return Array.from({ length: n }, (_, i) => 8 + (i * 84) / (n - 1));
}

/** A label for a file name: "Harbor at night.png" → "harbor at night". */
export function labelFromFile(name: string, max = 40): string {
  return name.normalize('NFC').replace(/\.[a-z0-9]+$/i, '').replace(/[_\-\s]+/g, ' ').trim().toLowerCase().slice(0, max).trim() || 'image';
}

/** Renames a record key without changing the key order. */
export function renameKey<T>(rec: Record<string, T>, from: string, to: string): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec)) out[k === from ? to : k] = v;
  return out;
}
