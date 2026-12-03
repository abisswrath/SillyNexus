import { describe, expect, it } from 'vitest';
import type { Story, Turn, Usage } from '../src/core/types.ts';
import {
  fmtCost,
  fmtPct,
  fmtTokens,
  labelFromFile,
  localStats,
  prettyJson,
  renameKey,
  sessionTotals,
  spriteSlots,
} from '../src/components/stats.ts';

const usage = (p: Partial<Usage>): Usage => ({
  promptTokens: null,
  completionTokens: null,
  totalTokens: null,
  cacheReadTokens: null,
  cacheWriteTokens: null,
  cost: null,
  costUsd: null,
  diagnostics: null,
  ...p,
});

const turn = (p: Partial<Turn>): Turn => ({
  id: 't',
  kind: 'action',
  input: '',
  narration: '',
  createdAt: 0,
  source: 'api',
  model: null,
  usage: null,
  toolEvents: [],
  exchange: [],
  snapshot: null,
  rounds: [],
  prefixHash: null,
  firstDiff: null,
  ...p,
});

describe('SN-005B UI helpers', () => {
  it('formats unknown values as unknown, never as zero', () => {
    expect(fmtTokens(null)).toBe('unknown');
    expect(fmtPct(null)).toBe('unknown');
    expect(fmtCost(null)).toBe('unknown');
    expect(fmtTokens(1234)).toBe('1,234');
    expect(fmtTokens(12_345)).toBe('12.3k');
    expect(fmtTokens(250_000)).toBe('250k');
    expect(fmtPct(0.876)).toBe('88%');
    expect(fmtCost(0)).toBe('0');
    expect(fmtCost(0.0012)).toBe('0.0012');
    expect(fmtCost(0.12345)).toBe('0.1235');
  });

  it('derives local stats only from reported usage', () => {
    const empty = localStats(turn({}));
    expect(empty.cacheRatio).toBeNull();
    expect(empty.cost).toBeNull();
    const u = usage({ promptTokens: 1000, completionTokens: 200, cacheReadTokens: 800, cost: 0.002 });
    const s = localStats(
      turn({
        usage: u,
        rounds: [
          { usage: usage({ promptTokens: 400 }), toolCalls: 2, finishReason: 'tool_calls', toolChoice: null },
          { usage: usage({ promptTokens: 600 }), toolCalls: 0, finishReason: 'stop', toolChoice: null },
        ],
      }),
    );
    expect(s.rounds).toBe(2);
    expect(s.toolCalls).toBe(2);
    expect(s.contextTokens).toBe(600);
    expect(s.cacheRatio).toBeCloseTo(0.8);
    expect(s.cost).toBe(0.002);
  });

  it('sums session totals, skipping author turns and unknowns', () => {
    const story = {
      turns: [
        turn({ source: 'author', stats: { rounds: 0, toolCalls: 0, contextTokens: null, promptTokens: 9999, completionTokens: null, cachedTokens: null, cacheRatio: null, cost: 9, costUsd: null } }),
        turn({ stats: { rounds: 1, toolCalls: 0, contextTokens: 10, promptTokens: 10, completionTokens: 5, cachedTokens: null, cacheRatio: null, cost: 0.5, costUsd: null } }),
        turn({ stats: { rounds: 1, toolCalls: 0, contextTokens: 20, promptTokens: 20, completionTokens: 5, cachedTokens: 8, cacheRatio: 0.4, cost: null, costUsd: null } }),
      ],
    } as unknown as Story;
    const t = sessionTotals(story);
    expect(t.turns).toBe(2);
    expect(t.promptTokens).toBe(30);
    expect(t.cachedTokens).toBe(8);
    expect(t.cost).toBe(0.5);
    expect(t.costTurns).toBe(1);
  });

  it('places sprites symmetrically', () => {
    expect(spriteSlots(0)).toEqual([]);
    expect(spriteSlots(1)).toEqual([50]);
    const six = spriteSlots(6);
    expect(six).toHaveLength(6);
    expect(six[0]).toBe(8);
    expect(six[5]).toBeCloseTo(92);
  });

  it('labels files and renames keys in order', () => {
    expect(labelFromFile('Harbor_at-night.PNG')).toBe('harbor at night');
    expect(labelFromFile('.png')).toBe('image');
    expect(Object.keys(renameKey({ a: 1, b: 2, c: 3 }, 'b', 'z'))).toEqual(['a', 'z', 'c']);
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson('not json')).toBe('not json');
  });
});
