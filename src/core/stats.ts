import type { RoundInfo, Turn, TurnStats } from './types.ts';
import { usdOf } from './spend.ts';

function sumKnown(vals: (number | null | undefined)[]): number | null {
  const known = vals.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  return known.length && known.length === vals.length ? known.reduce((a, b) => a + b, 0) : null;
}

/** Aggregates provider-reported usage over all rounds. Cache % is computed strictly over narration rounds so the media picker never wipes or dilutes it. */
export function statsFromRounds(rounds: RoundInfo[]): TurnStats {
  const promptTokens = sumKnown(rounds.map((r) => r.usage?.promptTokens));
  const narrationRounds = rounds.filter((r) => r.purpose !== 'media' && r.purpose !== 'sheets');
  const cacheRounds = narrationRounds.length ? narrationRounds : rounds;
  const cachedTokens = sumKnown(cacheRounds.map((r) => r.usage?.cacheReadTokens));
  const cachePrompt = sumKnown(cacheRounds.map((r) => r.usage?.promptTokens));
  const last = [...narrationRounds].reverse()[0];
  const ctx = last?.usage?.promptTokens;
  return {
    rounds: rounds.length,
    toolCalls: rounds.reduce((a, r) => a + (r.toolCalls ?? 0), 0),
    contextTokens: typeof ctx === 'number' && Number.isFinite(ctx) ? ctx : null,
    promptTokens,
    completionTokens: sumKnown(rounds.map((r) => r.usage?.completionTokens)),
    reasoningTokens: sumKnown(narrationRounds.map((r) => r.usage?.reasoningTokens)),
    cachedTokens,
    cacheRatio: cachePrompt !== null && cachedTokens !== null && cachePrompt > 0 ? Math.min(1, cachedTokens / cachePrompt) : null,
    cost: sumKnown(rounds.map((r) => r.usage?.cost)),
    costUsd: sumKnown(rounds.map((r) => (r.usage ? usdOf(r.usage) : null))),
  };
}

export function turnStats(turn: Turn): TurnStats {
  return statsFromRounds(turn.rounds ?? []);
}

/** An authored opening is free until its first model-generated continuation. */
export function hasModelRounds(turn: Pick<Turn, 'source' | 'rounds'>): boolean {
  return turn.source !== 'author' || turn.rounds.length > 0;
}
