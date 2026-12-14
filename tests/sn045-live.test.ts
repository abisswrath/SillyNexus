import { describe, expect, it } from 'vitest';
import { consumeCompletionStream } from '../server/stream.ts';
import { createSampleStory } from './fixtures.ts';
import { DEFAULT_SETTINGS } from '../src/core/defaults.ts';
import { OPENROUTER_BASE_URL } from '../src/core/endpoint.ts';
import { runTurn, type RunProgress, type Transport } from '../src/core/runTurn.ts';
import type { GenerateOk, GenerationDelta, Settings } from '../src/core/types.ts';

const encode = new TextEncoder();
const event = (delta: unknown, finish: string | null = null) =>
  `data: ${JSON.stringify({ model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
const tail = 'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1}}\n\ndata: [DONE]\n\n';

/** A body whose chunks are released one at a time by the test. */
function gated() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(c) { controller = c; } });
  return { body, push: (s: string) => controller.enqueue(encode.encode(s)), close: () => controller.close() };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('SN-045 live transport', () => {
  it('delivers prose, readable reasoning and the tool name before the stream ends, without args or ids', async () => {
    const g = gated(), seen: GenerationDelta[] = [];
    const done = consumeCompletionStream(g.body, async (d) => { seen.push(d); }, undefined, { tools: true });
    g.push(event({ reasoning: 'Weighing it. ' })); await tick();
    expect(seen).toEqual([{ reasoning: 'Weighing it. ' }]);
    g.push(event({ content: 'Rain falls' })); await tick();
    expect(seen.at(-1)).toEqual({ content: 'Rain falls' });
    g.push(event({ tool_calls: [{ index: 0, id: 'secret-id', function: { name: 'edit_sheets', arguments: '{"ops":[{"amount":-1' } }] })); await tick();
    expect(seen.at(-1)).toEqual({ tool: { index: 0, name: 'edit_sheets' } });
    g.push(event({ tool_calls: [{ index: 0, function: { arguments: '}]}' } }] })); await tick();
    expect(seen.filter((d) => d.tool)).toHaveLength(1);
    const before = seen.length;
    g.push(event({}, 'tool_calls') + tail); g.close();
    const result = await done;
    expect(seen.length).toBeGreaterThanOrEqual(before);
    expect(JSON.stringify(seen)).not.toMatch(/secret-id|amount|ops/);
    expect(result.toolCalls?.[0]?.function.name).toBe('edit_sheets');
  });
  it('shows a provider-supplied readable summary, never ciphertext or a signature, and keeps the summary at completion', async () => {
    const g = gated(), seen: GenerationDelta[] = [];
    const part = { type: 'reasoning.summary', index: 0, summary: 'Checking the tide.', signature: 'SIGNATURE-ONLY' };
    const opaque = { type: 'reasoning.encrypted', data: 'CIPHERTEXT-ONLY', text: 'NOT-A-SUMMARY' };
    const done = consumeCompletionStream(g.body, async d => { seen.push(d); }, undefined, { tools: true });
    g.push(event({ reasoning: '', reasoning_details: [part, opaque] })); await tick();
    expect(seen).toEqual([{ reasoning: 'Checking the tide.' }]);
    g.push(event({ content: 'The bell rings.' }, 'stop') + tail); g.close();
    const result = await done;
    expect(result.reasoning).toBe('Checking the tide.');
    expect(result.reasoningDetails).toEqual([part, opaque]); // Unchanged for the existing same-turn provider protocol.
  });
  it('does not announce tools when functions are off or the name is invalid', async () => {
    const seen: GenerationDelta[] = [];
    const g = gated();
    const done = consumeCompletionStream(g.body, async (d) => { seen.push(d); }, undefined, { tools: true });
    g.push(event({ tool_calls: [{ index: 0, function: { name: 'bad name!{}' } }] }) + event({ content: 'x' }, 'stop') + tail); g.close();
    await done;
    expect(seen.some((d) => d.tool)).toBe(false);
    const off: GenerationDelta[] = [], g2 = gated();
    const done2 = consumeCompletionStream(g2.body, async (d) => { off.push(d); });
    g2.push(event({ content: 'x', tool_calls: [{ index: 0, function: { name: 'edit_sheets' } }] }, 'stop') + tail); g2.close();
    await done2;
    expect(off.some((d) => d.tool)).toBe(false);
  });
});

const settings: Settings = { ...DEFAULT_SETTINGS, baseUrl: OPENROUTER_BASE_URL, model: 'synthetic/narrator', provider: undefined, reasoning: undefined };
const ok = (content: string, patch: Partial<GenerateOk> = {}): GenerateOk => ({
  ok: true, content, finishReason: 'stop', model: settings.model, requestId: null, request: { url: 'mock:', body: '' },
  usage: { prompt_tokens: 3, completion_tokens: 1 }, providerExtras: {}, ...patch,
});

describe('SN-045 live runTurn progress', () => {
  it('streams prose and reasoning before the single narration round resolves', async () => {
    const s = createSampleStory(false), log: string[] = [], progress: RunProgress[] = [];
    let release!: () => void;
    const hold = new Promise<void>((r) => { release = r; });
    const transport: Transport = async (b, _s, delta) => {
      delta?.({ reasoning: 'Checking the harbor. ' });
      delta?.({ reasoning: 'Quiet night.' });
      delta?.({ content: 'The wharf ' });
      delta?.({ content: 'is quiet.' });
      log.push('streamed');
      await hold;
      return { ...ok('The wharf is quiet.', { reasoning: 'Checking the harbor. Quiet night.' }), request: { url: 'mock:', body: JSON.stringify(b) } };
    };
    const run = runTurn(s, settings, 'Look around.', transport, { onProgress: (p) => { progress.push(p); log.push(`p:${p.round}:${p.complete ? 'done' : 'live'}`); } });
    await tick(); await tick();
    expect(log).toContain('streamed');
    const live = progress.at(-1)!;
    expect(live.complete).toBe(false);
    expect(live.content).toBe('The wharf is quiet.');
    expect(live.reasoning).toBe('Checking the harbor. Quiet night.');
    release();
    const res = await run;
    if (!res.ok) throw Error('expected commit');
    expect(res.turn.narration).toBe('The wharf is quiet.');
    expect(res.turn.reasoning).toBe('Checking the harbor. Quiet night.');
    expect(progress.at(-1)!.complete).toBe(true);
    expect(progress.at(-1)!.content).toBe('The wharf is quiet.');
  });
  it('commits nothing when the turn is stopped mid-round', async () => {
    const s = createSampleStory(false), ac = new AbortController();
    const before = s.turns.length;
    const transport: Transport = async (_b, _s, delta) => {
      delta?.({ content: 'Half a sentence' });
      ac.abort();
      throw new DOMException('Aborted', 'AbortError');
    };
    const res = await runTurn(s, settings, 'Pay.', transport, { signal: ac.signal });
    expect(res.ok).toBe(false);
    expect(s.turns.length).toBe(before);
  });
});
