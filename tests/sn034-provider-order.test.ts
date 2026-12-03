import { describe, expect, it } from 'vitest';
import { isOfficialProvider, parseOpenRouterEndpoints, sortProviders } from '../src/core/providers.ts';
import type { ProviderOption, ProviderSort } from '../src/core/providers.ts';

function option(id: string, quantization: string | null, output = 1): ProviderOption {
  return parseOpenRouterEndpoints({ data: { endpoints: [{
    tag: id, quantization, pricing: { completion: output / 1e6 },
  }] } })!.providers[0]!;
}
const ids = (rows: readonly ProviderOption[]) => rows.map((row) => row.id);

describe('provider menu priorities', () => {
  it.each([
    ['deepseek', 'deepseek/deepseek-v4-pro'],
    ['deepseek/fp8', 'DeepSeek-AI/DeepSeek-V3:free'],
    ['openai', 'openai/gpt-4.1'],
    ['anthropic', 'anthropic/claude-sonnet-4'],
    ['mistral', 'mistralai/mistral-large'],
    ['moonshotai/int8', 'moonshotai/kimi-k2'],
    ['moonshot', 'moonshotai/kimi-k2'],
    ['z-ai/fp8', 'z-ai/glm-5.3'],
    ['zai', 'z-ai/glm-5.3'],
  ])('recognizes the creator route %s for %s', (id, model) => {
    expect(isOfficialProvider({ id }, model)).toBe(true);
  });

  it.each([
    ['deepseek-host', 'deepseek/deepseek-v4-pro'],
    ['reseller/deepseek', 'deepseek/deepseek-v4-pro'],
    ['deepseek', 'other/deepseek-remix'],
    ['deepseek', 'deepseek-v4-pro'],
    ['deepseek', ''],
  ])('does not infer official status for %s on %s', (id, model) => {
    expect(isOfficialProvider({ id }, model)).toBe(false);
  });

  it('does not trust an official-looking display name', () => {
    const reseller = { ...option('reseller', 'fp16'), name: 'DeepSeek Official' };
    expect(isOfficialProvider(reseller, 'deepseek/deepseek-v4-pro')).toBe(false);
  });

  it('orders recognized precision by bits, leaves unknowns last and never mutates discovery', () => {
    const rows = [
      option('z-unknown', 'unknown'), option('d-four', 'mxfp4'), option('c-eight', 'INT8'),
      option('b-sixteen', 'bf16'), option('a-thirty-two', 'fp32'), option('e-missing', null),
      option('f-unranked', 'mixed'), option('b-sixteen-fp', ' FP16 '), option('c-eight-fp', 'fp8'),
      option('d-four-nv', 'nvfp4'), option('d-four-int', 'int4'), option('d-four-fp', 'fp4'),
    ];
    const before = structuredClone(rows);
    expect(ids(sortProviders(rows, 'precision'))).toEqual([
      'a-thirty-two', 'b-sixteen', 'b-sixteen-fp', 'c-eight', 'c-eight-fp',
      'd-four', 'd-four-fp', 'd-four-int', 'd-four-nv', 'e-missing', 'f-unranked', 'z-unknown',
    ]);
    expect(rows).toEqual(before);
  });

  it.each<ProviderSort>(['precision', 'price', 'speed', 'ttft'])('keeps the official route first for %s even with unknown precision and high price', (by) => {
    const official = { ...option('deepseek', 'unknown', 99), tps: 1, ttftMs: 9999 };
    const reseller = { ...option('reseller', 'fp32', 0), tps: 9999, ttftMs: 1 };
    expect(ids(sortProviders([reseller, official], by, 'deepseek/deepseek-v4-pro'))).toEqual(['deepseek', 'reseller']);
    expect(official.quantization).toBe('unknown');
  });

  it('sorts official variants within their group before reseller precision', () => {
    const rows = [option('reseller', 'fp32'), option('deepseek/unknown', null), option('deepseek/fp8', 'fp8')];
    expect(ids(sortProviders(rows, 'precision', 'deepseek/deepseek-v4-pro'))).toEqual([
      'deepseek/fp8', 'deepseek/unknown', 'reseller',
    ]);
  });

  it('preserves ordinary sorting when no creator route exists or no model is supplied', () => {
    const rows = [option('b', null, 2), option('a', 'fp8', 1)];
    expect(ids(sortProviders(rows, 'price'))).toEqual(['a', 'b']);
    expect(ids(sortProviders(rows, 'price', 'deepseek/deepseek-v4-pro'))).toEqual(['a', 'b']);
    expect(ids(sortProviders([], 'precision', 'deepseek/deepseek-v4-pro'))).toEqual([]);
  });
});
