import { describe, expect, it } from 'vitest';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { parseModel, filterModels } from '../src/core/models.ts';
import { reasoningParameters, reasoningProfile } from '../src/core/reasoning.ts';
import { parseStory } from '../src/core/storage.ts';
import { buildRequest } from '../src/core/prompts.ts';
import { runTurn } from '../src/core/runTurn.ts';
import { canRetryFrom, retryFrom, oocInput } from '../src/core/actions.ts';
import type { GenerateOk, ChatBody } from '../src/core/types.ts';

const settings = { ...DEFAULT_SETTINGS, model: 'test-model', provider: undefined, reasoning: undefined };
const reply = (content: string): GenerateOk => ({
  ok: true, content, reasoning: null, usage: null, providerExtras: {},
  model: 'test-model', requestId: null, finishReason: 'stop', request: { url: 'https://mock.invalid', body: '' },
});
const model = parseModel({ id: 'test-model', capabilities: { reasoning: true }, reasoning_efforts: ['none', 'low', 'high'] })!;

describe('reasoning controls', () => {
  it('defaults to omission, sends real Off, and only allows advertised efforts', () => {
    const profile = reasoningProfile(model, settings.baseUrl);
    expect(reasoningParameters(profile, model.id, settings.baseUrl)).toEqual({ ok: true, params: {} });
    expect(reasoningParameters({ ...profile, mode: 'off' }, model.id, settings.baseUrl)).toEqual({ ok: true, params: { reasoning_effort: 'none' } });
    expect(reasoningParameters({ ...profile, mode: 'on', effort: 'low' }, model.id, settings.baseUrl)).toEqual({ ok: true, params: { reasoning_effort: 'low' } });
    expect(reasoningParameters({ ...profile, mode: 'on' }, model.id, settings.baseUrl)).toEqual({ ok: true, params: { reasoning: { enabled: true } } });
    expect(reasoningParameters({ ...profile, mode: 'on', effort: 'medium' }, model.id, settings.baseUrl).ok).toBe(false);
    expect(reasoningParameters({ ...profile, mode: 'off', efforts: ['low', 'high'] }, model.id, settings.baseUrl).ok).toBe(false);
  });
  it('rejects unknown capability and stale model/endpoint settings', () => {
    const profile = { ...reasoningProfile(model, settings.baseUrl), mode: 'on' as const };
    expect(reasoningParameters({ ...profile, supported: null }, model.id, settings.baseUrl).ok).toBe(false);
    expect(reasoningParameters(profile, 'different-model', settings.baseUrl).ok).toBe(false);
    expect(reasoningParameters(profile, model.id, 'https://other.invalid/v1').ok).toBe(false);
  });
  it('persists compatible controls and puts them in the exact request, never history', () => {
    const s = createSampleStory();
    s.play!.reasoning = { ...reasoningProfile(model, settings.baseUrl), mode: 'on', effort: 'high' };
    const restored = parseStory(s)!;
    expect(restored.play!.reasoning).toEqual(s.play!.reasoning);
    const request = buildRequest(restored, settings, 'Act');
    if (!request.ok) throw new Error(request.reason);
    expect(request.body.reasoning_effort).toBe('high');
    expect(request.body.stream).toBe(true);
    expect(request.body.stream_options).toEqual({ include_usage: true });
    expect(JSON.stringify(request.body.messages)).not.toContain('reasoning_effort');
    restored.play!.streaming = false;
    const buffered = buildRequest(restored, settings, 'Act');
    expect(buffered.ok && buffered.body.stream).toBeUndefined();
  });
});

describe('streaming engine and historical retry', () => {
  it('reports live progress but does not commit a failed or stopped partial turn', async () => {
    const s = createSampleStory();
    const original = JSON.stringify(s);
    const chunks: string[] = [];
    const failed = await runTurn(s, settings, 'Act', async (_b, _signal, delta) => {
      delta?.({ reasoning: 'Visible reasoning', content: 'Partial reply' });
      return { ok: false, error: { code: 'interrupted', message: 'Interrupted' } };
    }, { onProgress: (p) => chunks.push(p.content) });
    expect(failed.ok).toBe(false);
    expect(chunks).toContain('Partial reply');
    expect(JSON.stringify(s)).toBe(original);
    const aborted = await runTurn(s, settings, 'Act', async (_b, _signal, delta) => { delta?.({ content: 'Partial' }); return { aborted: true }; });
    expect(aborted).toMatchObject({ ok: false, aborted: true });
    expect(JSON.stringify(s)).toBe(original);
  });
  it('retries from an old turn using only its past, removes descendants on success, and retains originals on failure', async () => {
    let s = createSampleStory();
    for (const [input, text] of [['one', 'First.'], ['two', 'Second.'], ['three', 'Third.']]) {
      const result = await runTurn(s, settings, input!, async () => reply(text!));
      if (!result.ok) throw new Error('Setup failed');
      s = result.story;
    }
    const before = JSON.stringify(s);
    const requests: ChatBody[] = [];
    const result = await retryFrom(s, 1, settings, async (body) => { requests.push(body); return reply('New first.'); }, 'More dialogue');
    if (!result.ok) throw new Error('Retry failed');
    expect(result.story.turns).toHaveLength(2);
    expect(result.turn.swipes!.map((swipe) => swipe.narration)).toEqual(['First.', 'New first.']);
    expect(JSON.stringify(requests)).not.toContain('Second.');
    expect(JSON.stringify(requests)).not.toContain('Third.');
    expect(JSON.stringify(requests)).toContain('More dialogue');
    expect(JSON.stringify(s)).toBe(before);
    const failed = await retryFrom(s, 1, settings, async () => ({ ok: false, error: { code: 'failed', message: 'failed' } }));
    expect(failed.ok).toBe(false);
    expect(JSON.stringify(s)).toBe(before);
    s.chapters = [{ id: 'ch', title: 'Frozen', summary: 'Summary', fromTurn: 0, toTurn: 2, frozenAt: 0 }];
    expect(canRetryFrom(s, 1)).toBe(false);
  });
  it('formats the existing draft as OOC without losing its contents', () => {
    expect(oocInput('  Slow down and let me speak.  ')).toBe('[OOC: Slow down and let me speak.]');
    expect(oocInput('Line one\nLine two')).toBe('[OOC: Line one\nLine two]');
    expect(oocInput('   ')).toBe('');
  });
});

describe('expanded model metadata', () => {
  it('filters creator separately from provider and uses numeric boundaries with unknown excluded', () => {
    const a = parseModel({ id: 'creator/a', owned_by: 'creator', providers: ['route'], context_length: 128000, open_weights: true, category: 'text', pricing: { unit: 'per_million_tokens', currency: 'USD', prompt: 1, completion: 2, cacheReadInputPer1kTokens: 0.0001, cacheWriteInputPer1kTokens: 0.001 } })!;
    const b = parseModel({ id: 'unknown' })!;
    expect(a.cacheWritePerM).toBe(1);
    expect(filterModels([a, b], { creators: ['creator'], providers: ['route'], categories: ['text'], minContext: 100000, maxInputPrice: 1, maxOutputPrice: 2, cacheOnly: true, openWeightsOnly: true })).toEqual([a]);
    expect(filterModels([a], { creators: ['route'] })).toEqual([]);
    expect(filterModels([a, b], { maxInputPrice: 0 })).toEqual([]);
  });
});
