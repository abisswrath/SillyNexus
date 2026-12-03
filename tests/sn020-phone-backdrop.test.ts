import { describe, expect, it } from 'vitest';
import { parsePresentation } from '../src/core/storage.ts';

describe('SN-020 phone text backdrop', () => {
  it('defaults to 80 when missing or invalid', () => {
    expect(parsePresentation({}).phoneTextBackdrop).toBe(80);
    expect(parsePresentation(undefined).phoneTextBackdrop).toBe(80);
    expect(parsePresentation({ phoneTextBackdrop: 'x' }).phoneTextBackdrop).toBe(80);
  });

  it('keeps valid values and clamps to 0-100', () => {
    expect(parsePresentation({ phoneTextBackdrop: 35 }).phoneTextBackdrop).toBe(35);
    expect(parsePresentation({ phoneTextBackdrop: 0 }).phoneTextBackdrop).toBe(0);
    expect(parsePresentation({ phoneTextBackdrop: -20 }).phoneTextBackdrop).toBe(0);
    expect(parsePresentation({ phoneTextBackdrop: 400 }).phoneTextBackdrop).toBe(100);
  });
});
