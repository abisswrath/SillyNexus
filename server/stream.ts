import type { GenerateOk, GenerationAccounting, GenerationDelta } from '../src/core/types.ts';
import { CompletionProtocolError, streamLines, StreamReasoningDetails, StreamToolCalls } from '../src/core/stream.ts';
import { DegenerateOutputError, createRunawayGuard } from '../src/core/runaway.ts';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Narration that cannot be stored anyway; still a hard stop (narrator runaway). */
export const MAX_CONTENT_CHARS = 100_000;
/** Readable reasoning kept for display. Beyond it the text is dropped (with a visible marker) while the stream is still consumed. */
export const MAX_DISPLAY_REASONING_CHARS = 200_000;
/** Reasoning that must be passed back to the provider (plain string + reasoning_details). Never shortened; over this the reply fails. */
export const MAX_PASSBACK_REASONING = 8 * 1024 * 1024;
/** One SSE event (a signed/encrypted reasoning block can be large). */
export const MAX_EVENT_BYTES = 16 * 1024 * 1024;
/** Last-resort ceiling on bytes read from one streamed reply. Duration is not limited. */
export const MAX_WIRE_BYTES = 256 * 1024 * 1024;

async function* sseEvents(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let lines: string[] = [];
  let length = 0;
  for await (const line of streamLines(stream, MAX_WIRE_BYTES, MAX_EVENT_BYTES)) {
    if (line === '') {
      if (lines.length) yield lines.join('\n');
      lines = [];
      length = 0;
    } else if (line.startsWith('data:')) {
      const data = line.slice(5).replace(/^ /, '');
      length += Buffer.byteLength(data, 'utf8') + (lines.length ? 1 : 0);
      if (length > MAX_EVENT_BYTES) throw new Error('A streaming event exceeded the size limit.');
      lines.push(data);
    }
  }
  if (lines.length) yield lines.join('\n');
}

/** Readable reasoning is display-only: drop the excess (never throw) and say so once. */
export function boundedReasoningNote(): string {
  return '\n\n[Further reasoning text was not kept: it exceeded the display size limit. The reply itself was not affected.]';
}

export function plainReasoning(message: Record<string, unknown>): string | undefined {
  if (typeof message.reasoning === 'string' && message.reasoning) return message.reasoning;
  if (typeof message.reasoning_content === 'string') return message.reasoning_content;
  return typeof message.reasoning === 'string' ? message.reasoning : undefined;
}

/** Never surface encrypted/signature blocks as readable reasoning. */
export function readableReasoning(message: Record<string, unknown>): string {
  const plain = plainReasoning(message);
  if (plain) return plain;
  if (!Array.isArray(message.reasoning_details)) return '';
  const text = message.reasoning_details.flatMap((part) =>
    object(part) && part.type === 'reasoning.text' && typeof part.text === 'string' ? [part.text] : [],
  ).join('');
  return text || message.reasoning_details.flatMap((part) =>
    object(part) && part.type === 'reasoning.summary' && typeof part.summary === 'string' ? [part.summary] : [],
  ).join('');
}

export class CompletionStreamError extends Error {
  readonly code: 'upstream_error' | 'stream_incomplete' | 'length' | 'content_filter' | 'empty_response';
  constructor(code: CompletionStreamError['code'], message: string) { super(message); this.code = code; }
}

export function emptyCompletionError(finishReason: unknown): CompletionStreamError {
  if (finishReason === 'length') return new CompletionStreamError('length', 'The model reached its output limit before returning text or a function call. Nothing was saved.');
  if (finishReason === 'content_filter') return new CompletionStreamError('content_filter', 'The provider filtered the reply before returning text or a function call. Nothing was saved.');
  return new CompletionStreamError('empty_response', 'The model returned no text. Nothing was added to the story.');
}

/** Usage frames are snapshots, not charges to add. A later token-only frame must not erase a reported price. */
function reportedFields(previous: unknown, next: unknown): unknown {
  if (!object(previous)) return next;
  if (!object(next)) return previous;
  return { ...previous, ...Object.fromEntries(Object.entries(next).filter(([k, v]) => v != null || previous[k] == null)) };
}

export async function consumeCompletionStream(
  body: ReadableStream<Uint8Array>,
  onDelta: (delta: GenerationDelta) => Promise<void>,
  onRaw?: (data: string, msOffset: number) => void,
  options?: { tools: boolean; onAccounting?: (value: GenerationAccounting) => Promise<void> },
): Promise<Omit<GenerateOk, 'ok' | 'requestId' | 'request'>> {
  const began = Date.now();
  let content = '';
  let reasoning = '';
  let plain: string | undefined;
  let reasoningContent = false;
  const calls = options?.tools ? new StreamToolCalls() : null;
  let details: StreamReasoningDetails | undefined;
  let usage: unknown = null;
  const providerExtras: Record<string, unknown> = {};
  let model: string | null = null;
  let finishReason: string | null = null;
  let terminal = false;
  const guard = createRunawayGuard();
  let displayStopped = false;
  let plainBytes = 0, detailBytes = 0;
  for await (const data of sseEvents(body)) {
    onRaw?.(data, Date.now() - began);
    if (data.trim() === '[DONE]') { terminal = true; break; }
    let chunk: unknown;
    try { chunk = JSON.parse(data); } catch { throw new CompletionProtocolError('The provider sent a malformed streaming event.'); }
    if (!object(chunk)) throw new CompletionProtocolError('The provider sent an invalid streaming event.');
    if (typeof chunk.model === 'string') model = chunk.model.slice(0, 200);
    if (chunk.usage != null) usage = reportedFields(usage, chunk.usage);
    if (chunk.x_nanogpt_pricing !== undefined) providerExtras.x_nanogpt_pricing = reportedFields(providerExtras.x_nanogpt_pricing, chunk.x_nanogpt_pricing);
    if (options?.onAccounting && (chunk.usage != null || chunk.x_nanogpt_pricing != null)) {
      await options.onAccounting({ usage, providerExtras: { ...providerExtras } });
    }
    const choice = Array.isArray(chunk.choices) ? chunk.choices.find((v) => object(v) && (v.index === 0 || v.index === undefined)) : null;
    if (chunk.error || (object(choice) && choice.finish_reason === 'error')) {
      throw new CompletionStreamError('upstream_error', 'The provider reported an error during generation. The partial reply was not saved.');
    }
    if (!object(choice)) continue;
    if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
    const delta = object(choice.delta) ? choice.delta : {};
    const text = typeof delta.content === 'string' ? delta.content : '';
    const thinking = readableReasoning(delta);
    if (calls) {
      if (delta.tool_calls != null) {
        for (const tool of calls.add(delta.tool_calls)) await onDelta({ tool });
      }
      if (delta.reasoning_details != null) {
        if (!Array.isArray(delta.reasoning_details)) throw new CompletionProtocolError('The provider sent invalid reasoning_details.');
        if (delta.reasoning_details.length) {
          detailBytes += Buffer.byteLength(JSON.stringify(delta.reasoning_details));
          if (detailBytes <= MAX_PASSBACK_REASONING) (details ??= new StreamReasoningDetails()).add(delta.reasoning_details);
          else details = undefined;
        }
      }
      const fragment = plainReasoning(delta);
      if (fragment !== undefined) {
        if (!delta.reasoning && typeof delta.reasoning_content === 'string') reasoningContent = true;
        plainBytes += Buffer.byteLength(fragment);
        plain = plainBytes <= MAX_PASSBACK_REASONING && (!detailBytes || plainBytes <= MAX_DISPLAY_REASONING_CHARS)
          ? (plain ?? '') + fragment : undefined;
      }
    }
    content += text;
    if (content.length > MAX_CONTENT_CHARS) throw new Error('The generated text exceeded the supported size limit.');
    const runaway = (text ? guard.feed('content', text) : null) ?? (thinking ? guard.feed('reasoning', thinking) : null);
    if (runaway) throw new DegenerateOutputError(runaway);
    let shown = '';
    if (thinking) {
      if (!displayStopped) {
        const room = MAX_DISPLAY_REASONING_CHARS - reasoning.length;
        if (thinking.length <= room) shown = thinking;
        else {
          let cut = room;
          const last = thinking.charCodeAt(cut - 1);
          if (cut > 0 && last >= 0xd800 && last <= 0xdbff) cut--;
          shown = thinking.slice(0, cut) + boundedReasoningNote();
          displayStopped = true;
        }
      }
    }
    reasoning += shown;
    if (text || shown) await onDelta({ ...(text ? { content: text } : {}), ...(shown ? { reasoning: shown } : {}) });
  }
  if (!terminal) throw new CompletionStreamError('stream_incomplete', 'The provider stream ended before its completion marker. The partial reply was not saved.');
  const toolCalls = calls?.finish();
  // A final answer doesn't need replay data. Refuse an unrepresentable tool continuation, not the answer.
  if (toolCalls?.length && (detailBytes || plainBytes) > MAX_PASSBACK_REASONING) throw new CompletionProtocolError('The data required to resume this function call exceeds the replay limit. Nothing was committed.');
  const display = plain !== undefined && plain.length <= MAX_DISPLAY_REASONING_CHARS && (plain.trim() || !reasoning.trim())
    ? plain : reasoning.trim() ? reasoning : null;
  const replayLarger = toolCalls?.length && !detailBytes && plain !== undefined && plain !== display;
  return { content, reasoning: display, usage, providerExtras, model, finishReason,
    ...(toolCalls?.length && !detailBytes && reasoningContent ? { reasoningField: 'reasoning_content' as const } : {}),
    ...(replayLarger ? { replayReasoning: plain } : {}),
    ...(toolCalls?.length ? { toolCalls } : {}), ...(details ? { reasoningDetails: details.parts } : {}) };
}
