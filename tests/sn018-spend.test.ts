import { describe, expect, it } from 'vitest';
import {
  allVersionsTotal, applySpend, backfillLedger, emptyLedger, emptySession, fmtSA, fmtSABalance, fmtSARate, fmtTotal,
  ledgerTotal, recordSpend, sessionAdd, usdFromRaw, usdOf, type SpendRequest,
} from '../src/core/spend.ts';
import { normalizeUsage } from '../src/core/usage.ts';
import type { GenerateResponse, Story, Usage } from '../src/core/types.ts';
import { parseStory } from '../src/core/storage.ts';
import { createSampleStory } from './fixtures.ts';

const usage = (p: Partial<Usage>): Usage => ({
  promptTokens: null, completionTokens: null, totalTokens: null, cacheReadTokens: null, cacheWriteTokens: null,
  cost: null, costUsd: null, diagnostics: null, ...p,
});

const ok = (usageRaw: unknown, extras?: unknown): SpendRequest =>
  ({ response: { ok: true, usage: usageRaw, providerExtras: extras } as unknown as GenerateResponse });
const failed: SpendRequest = { response: { ok: false } as unknown as GenerateResponse };

describe('SN-018 usdOf precedence', () => {
  it('prefers the provider pricing costUsd', () => {
    expect(usdFromRaw({ cost: 5, currency: 'USD' }, { costUsd: 0.25, currency: 'USD', cost: 9 })).toBe(0.25);
  });
  it('uses usage.cost only when the currency is USD', () => {
    expect(usdFromRaw({ cost: 0.5, currency: 'usd' }, null)).toBe(0.5);
    expect(usdFromRaw({ cost: 0.5 }, null)).toBeNull();
    expect(usdFromRaw({ cost: 0.5, currency: 'EUR' }, null)).toBeNull();
  });
  it('falls back to pricing cost then amount when that object is USD', () => {
    expect(usdFromRaw({}, { currency: 'USD', cost: 0.1, amount: 0.2 })).toBe(0.1);
    expect(usdFromRaw({}, { currency: 'USD', amount: 0.2 })).toBe(0.2);
    expect(usdFromRaw({}, { cost: 0.1 })).toBeNull();
  });
  it('rejects negative and non-finite values', () => {
    expect(usdFromRaw({ cost: -1, currency: 'USD' }, null)).toBeNull();
    expect(usdFromRaw({ cost: Number.NaN, currency: 'USD' }, null)).toBeNull();
  });
  it('derives from stored usage saved before costUsd existed', () => {
    const old = { ...usage({ cost: 0.01, diagnostics: { usage: { cost: 0.01, currency: 'USD' } } }) } as Partial<Usage>;
    delete old.costUsd;
    expect(usdOf(old as Usage)).toBe(0.01);
    expect(usdOf({ ...usage({ cost: 0.01 }), costUsd: undefined } as unknown as Usage)).toBeNull();
    expect(usdOf(null)).toBeNull();
  });
  it('normalizeUsage sets costUsd only for USD', () => {
    expect(normalizeUsage({ prompt_tokens: 1, cost:     0.002, currency: 'USD' }, {})?.costUsd).toBe(0.002);
        expect(normalizeUsage({ prompt_tokens: 1, cost: 0.002 }, {})?.costUsd).toBeNull();
  });
});

describe('SN-018 SillyArcane formatting', () => {
  it.each([
    [null, 'unknown'], [0, '0 SA'], [0.00004, '<0.01 SA'], [0.00069795, '0.07 SA'], [0.0125, '1.25 SA'],
    [0.5, '50 SA'], [1.234, '123.4 SA'], [12.345, '1,234.5 SA'], [123.456, '12,346 SA'],
  ])('fmtSA(%s) = %s', (usd, text) => expect(fmtSA(usd)).toBe(text));
  it('formats rates and balances', () => {
    expect(fmtSARate(1.25)).toBe('125 SA/M');
    expect(fmtSARate(2.25)).toBe('225 SA/M');
    expect(fmtSARate(0.2)).toBe('20 SA/M');
    expect(fmtSARate(0.0001)).toBe('0.01 SA/M');
    expect(fmtSARate(null)).toBe('unknown');
    expect(fmtSABalance(12.3456)).toBe('1,234.56 SA');
    expect(fmtSABalance(null)).toBe('unknown');
  });
  it('shows a lower bound when some requests had no cost', () => {
    expect(fmtTotal({ usd: 0.5, requests: 2, unknown: 0 })).toBe('50 SA');
    expect(fmtTotal({ usd: 0.5, requests: 2, unknown: 1 })).toBe('≥ 50 SA');
    expect(fmtTotal({ usd: 0, requests: 2, unknown: 2 })).toBe('unknown');
  });
  it('never shows a non-zero rate as zero', () => {
    expect(fmtSARate(0.00001)).toBe('<0.01 SA/M');
    expect(fmtSARate(0)).toBe('0 SA/M');
  });
});

describe('SN-018 hydration backfill', () => {
  it('backfills a readable import with priced turns and no spend', () => {
    const s = createSampleStory();
    const raw = JSON.parse(JSON.stringify(s));
    raw.turns[0].rounds = [{ usage: usage({ costUsd: 0.02 }) }];
    delete raw.spend;
    const parsed = parseStory(raw)!;
    expect(parsed.spend?.backfilled).toBe(true);
    expect(parsed.spend?.narration.usd).toBeCloseTo(0.02, 10);
    expect(parsed.spend?.narration.requests).toBe(1);
  });
});

describe('SN-018 recording', () => {
  it('buckets by purpose and counts unknowns', () => {
    const l = recordSpend(undefined, 1, [
      ok({ cost: 0.01, currency: 'USD' }),
      { ...ok({ cost: 0.02, currency: 'USD' }), purpose: 'media' },
      ok({ cost: 0.5 }),
    ]);
    expect(l.narration).toEqual({ usd: 0.01, requests: 2, unknown: 1 });
    expect(l.media).toEqual({ usd: 0.02, requests: 1, unknown: 0 });
    expect(ledgerTotal(l)).toEqual({ usd: 0.03, requests: 3, unknown: 1 });
  });
  it('counts failed and stopped in-flight requests as unknown, never zero', () => {
    const l = recordSpend(undefined, 1, [ok({ cost: 0.01, currency: 'USD' }), failed], true);
    expect(l.narration).toEqual({ usd: 0.01, requests: 3, unknown: 2 });
  });
  it('records summaries in their own bucket', () => {
    const l = recordSpend(undefined, 1, [ok({ cost: 0.04, currency: 'USD' })], false, 'summary');
    expect(l.summary).toEqual({ usd: 0.04, requests: 1, unknown: 0 });
    expect(l.narration.requests).toBe(0);
  });
  it('applySpend is a no-op without requests and does not mutate', () => {
    const story = { createdAt: 5 } as Story;
    expect(applySpend(story, [])).toBe(story);
    const next = applySpend(story, [ok({ cost: 0.01, currency: 'USD' })]);
    expect(story.spend).toBeUndefined();
    expect(next.spend?.since).toBe(5);
  });
  it('accumulates the session in memory', () => {
    const s = sessionAdd(sessionAdd(emptySession(), [ok({ cost: 0.01, currency: 'USD' })]), [failed], true);
    expect(s).toEqual({ usd: 0.01, requests: 3, unknown: 2 });
  });
  it('a ledger is not lowered by removing turns', () => {
    const story = applySpend({ createdAt: 1, turns: [{}, {}] } as unknown as Story, [ok({ cost: 0.01, currency: 'USD' })]);
    const rewound = { ...story, turns: [] };
    expect(ledgerTotal(rewound.spend).usd).toBe(0.01);
  });
});

describe('SN-018 backfill and versions', () => {
  const round = (usd: number | null, purpose?: 'media') => ({ usage: usage({ costUsd: usd }), purpose });
  it('rebuilds from every swipe including picker rounds', () => {
    const l = backfillLedger([
      { swipes: [{ rounds: [round(0.01), round(0.02, 'media')] }, { rounds: [round(null)] }] },
      { rounds: [round(0.03)] },
    ], 7);
    expect(l.backfilled).toBe(true);
    expect(l.since).toBe(7);
    expect(l.narration).toEqual({ usd: 0.04, requests: 3, unknown: 1 });
    expect(l.media).toEqual({ usd: 0.02, requests: 1, unknown: 0 });
  });
  it('does not claim a backfill when there are no turns', () => {
    const l = backfillLedger([], 3);
    expect(l.backfilled).toBe(false);
    expect(l).toEqual({ ...emptyLedger(3) });
  });
  it('allVersionsTotal needs at least two versions', () => {
    expect(allVersionsTotal({ swipes: [{ rounds: [round(0.01)] }] })).toBeNull();
    expect(allVersionsTotal({ swipes: [{ rounds: [round(0.01)] }, { rounds: [round(null)] }] }))
      .toEqual({ usd: 0.01, requests: 2, unknown: 1 });
  });
});
