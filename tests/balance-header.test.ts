import { describe, expect, it } from 'vitest';
import { BALANCE_OFF, balanceText, balanceTitle } from '../src/core/balance.ts';

const data = { usd: 12.5, usdSpendable: 10, usdPending: 0.25, nano: null, subscription: null };

describe('NanoGPT balance at the top', () => {
  it('shows the balance in SA with two decimals', () => {
    expect(balanceText({ ...BALANCE_OFF, enabled: true, data, at: 0 })).toBe('1,250.00 SA');
  });

  it('never shows an unknown balance as 0', () => {
    expect(balanceText({ ...BALANCE_OFF, enabled: true, loading: true })).toBe('…');
    expect(balanceText({ ...BALANCE_OFF, enabled: true, error: 'No NanoGPT key is available.' })).toBe('—');
    expect(balanceText({ ...BALANCE_OFF, enabled: true, data: { ...data, usd: null }, at: 0 })).toBe('—');
    expect(balanceTitle({ ...BALANCE_OFF, enabled: true, error: 'No NanoGPT key is available.' })).toContain('Not available: No NanoGPT key is available.');
  });

  it('keeps the last figure when a later check fails, and says so', () => {
    const s = { ...BALANCE_OFF, enabled: true, data, at: 0, error: 'Could not reach the SillyNexus server.' };
    expect(balanceText(s)).toBe('1,250.00 SA');
    const title = balanceTitle(s);
    expect(title).toContain('Balance: 1,250.00 SA');
    expect(title).toContain('Spendable: 1,000.00 SA');
    expect(title).toContain('Pending usage: 25 SA');
    expect(title).toContain('The latest check failed: Could not reach the SillyNexus server.');
  });
});

describe('OpenRouter account balance text', () => {
  const base = { enabled: true, loading: false, data: null, at: null, error: null };
  it('never presents unknown as zero and keeps the last known value on error', async () => {
    const { openRouterBalanceText, openRouterBalanceTitle } = await import('../src/core/balance.ts');
    expect(openRouterBalanceText(base)).toBe('\u2014');
    expect(openRouterBalanceText({ ...base, loading: true })).toBe('\u2026');
    const data = { totalCredits: 10, totalUsage: 2.5, remaining: 7.5 };
    const s = { ...base, data, at: 1, error: 'Rate limited' };
    expect(openRouterBalanceText(s)).toMatch(/^\$7[.,]50$/);
    const t = openRouterBalanceTitle(s);
    expect(t).toContain('last known value');
    expect(t).toContain('lag');
    expect(t).not.toMatch(/NanoGPT/);
  });
});
