import type { GenerationDelta, ToolCall, Turn } from './types.ts';

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Finish reasons of a reply that ended before it was finished. `interrupted` is the app's own: the player kept what had arrived. */
const CUT = new Map([
  ['length', 'It reached the output token limit.'], ['max_tokens', 'It reached the output token limit.'],
  ['content_filter', 'The provider\'s filter stopped it.'], ['safety', 'The provider\'s filter stopped it.'],
  ['interrupted', 'It was stopped before its end.'],
]);

/** Why the reply on screen was cut, or null. Extend adds a round of its own, so an ending that did arrive clears this. */
export function cutReason(turn: Pick<Turn, 'rounds'>): string | null {
  const last = turn.rounds.findLast((r) => r.purpose !== 'media' && r.purpose !== 'sheets');
  return CUT.get(last?.finishReason?.toLowerCase() ?? '') ?? null;
}

export const replyCut = (turn: Pick<Turn, 'rounds'>): boolean => cutReason(turn) !== null;

export class CompletionProtocolError extends Error {}

/** Empty id/name are deliberately representable: the loop must see incomplete calls, not invented identifiers. */
export function isWireToolCall(call: unknown): call is ToolCall {
  return object(call) && call.type === 'function' && typeof call.id === 'string' && object(call.function)
    && typeof call.function.name === 'string' && typeof call.function.arguments === 'string';
}

function appendCall(raw: unknown, call: ToolCall = { id: '', type: 'function', function: { name: '', arguments: '' } }): ToolCall {
  if (!object(raw) || (raw.type != null && raw.type !== 'function') || (raw.id != null && typeof raw.id !== 'string')
      || (raw.function != null && !object(raw.function))) throw new CompletionProtocolError('The provider sent an invalid function call.');
  if (typeof raw.id === 'string' && !call.id) call.id = raw.id;
  const fn = raw.function;
  if (object(fn)) {
    if ((fn.name != null && typeof fn.name !== 'string') || (fn.arguments != null && typeof fn.arguments !== 'string')) {
      throw new CompletionProtocolError('The provider sent invalid function-call fields.');
    }
    if (typeof fn.name === 'string' && !call.function.name) call.function.name = fn.name;
    if (typeof fn.arguments === 'string') call.function.arguments += fn.arguments;
  }
  return call;
}

export function bufferedToolCalls(raw: unknown): ToolCall[] {
  if (raw == null) return [];
  if (!Array.isArray(raw)) throw new CompletionProtocolError('The provider sent an invalid tool_calls list.');
  return raw.map((entry) => appendCall(entry));
}

const MAX_STREAM_TOOL_CALLS = 64;
const MAX_STREAM_TOOL_ARGS_CHARS = 512 * 1024;

export class StreamToolCalls {
  private calls = new Map<number, ToolCall>();
  private totalArgsChars = 0;
  add(raw: unknown): NonNullable<GenerationDelta['tool']>[] {
    if (!Array.isArray(raw)) throw new CompletionProtocolError('The provider sent an invalid tool_calls list.');
    const starts: NonNullable<GenerationDelta['tool']>[] = [];
    for (const fragment of raw) {
      const index = object(fragment) ? fragment.index : null;
      if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 0) {
        throw new CompletionProtocolError('The provider sent an invalid function-call index.');
      }
      const previous = this.calls.get(index);
      if (!previous && this.calls.size >= MAX_STREAM_TOOL_CALLS) {
        throw new CompletionProtocolError('The provider returned too many function calls in one reply.');
      }
      const hadName = !!previous?.function.name;
      const beforeLen = previous?.function.arguments.length ?? 0;
      const call = appendCall(fragment, previous);
      this.totalArgsChars += call.function.arguments.length - beforeLen;
      if (this.totalArgsChars > MAX_STREAM_TOOL_ARGS_CHARS) {
        throw new CompletionProtocolError('The provider function-call arguments exceeded the size limit.');
      }
      this.calls.set(index, call);
      if (!hadName && /^[a-zA-Z0-9_-]{1,64}$/.test(call.function.name)) starts.push({ index, name: call.function.name });
    }
    return starts;
  }
  finish(): ToolCall[] {
    return [...this.calls].sort(([a], [b]) => a - b).map(([, call]) => call);
  }
}

/** Join identifiable text/summary blocks, including late signatures. Opaque and unkeyed blocks stay discrete. */
export class StreamReasoningDetails {
  readonly parts: unknown[] = [];
  private positions = new Map<string, number>();
  add(raw: unknown): void {
    if (!Array.isArray(raw)) throw new CompletionProtocolError('The provider sent invalid reasoning_details.');
    for (const part of raw) {
      if (!object(part) || (part.type !== 'reasoning.text' && part.type !== 'reasoning.summary')) {
        this.parts.push(part);
        continue;
      }
      const keys = [];
      if (typeof part.index === 'number') keys.push(`${part.type}/index/${part.index}`);
      if (typeof part.id === 'string' && part.id) keys.push(`${part.type}/id/${part.id}`);
      let pos = keys.map((k) => this.positions.get(k)).find((p) => p !== undefined);
      const prev = pos === undefined ? undefined : this.parts[pos];
      if (pos !== undefined && object(prev) && ['id', 'index', 'format'].every((k) => prev[k] == null || part[k] == null || prev[k] === part[k])) {
        const merged = { ...prev, ...part };
        for (const k of Object.keys(prev)) if (part[k] == null) merged[k] = prev[k];
        for (const k of ['text', 'summary', 'signature']) {
          if (typeof prev[k] === 'string' && typeof part[k] === 'string') merged[k] = prev[k] + part[k];
        }
        this.parts[pos] = merged;
      } else {
        pos = this.parts.push(part) - 1;
      }
      for (const key of keys) this.positions.set(key, pos);
    }
  }
}

/** Bounded UTF-8 lines shared by SSE ingestion and the local streaming transport. */
export async function* streamLines(stream: ReadableStream<Uint8Array>, maxBytes = 4 * 1024 * 1024, maxLine = 512 * 1024): AsyncGenerator<string> {
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let size = 0;
  let ended = false;
  try {
    while (!ended) {
      const { value, done } = await reader.read();
      ended = done;
      if (value) size += value.byteLength;
      if (size > maxBytes) throw new Error('The streaming response exceeded the size limit.');
      text += done ? decoder.decode() : decoder.decode(value, { stream: true });
      for (;;) {
        const index = text.search(/[\r\n]/);
        if (index < 0 || (!done && index === text.length - 1 && text[index] === '\r')) break;
        if (index > maxLine) throw new Error('A streaming frame exceeded the size limit.');
        const line = text.slice(0, index);
        const width = text[index] === '\r' && text[index + 1] === '\n' ? 2 : 1;
        text = text.slice(index + width);
        yield line;
      }
      if (text.length > maxLine) throw new Error('A streaming frame exceeded the size limit.');
    }
    if (text) yield text;
  } finally {
    // Cancel on early exit, including a terminal frame, so upstream connections cannot leak.
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function* sseData(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  let lines: string[] = [];
  let length = 0;
  for await (const line of streamLines(stream)) {
    if (line === '') {
      if (lines.length) yield lines.join('\n');
      lines = [];
      length = 0;
    } else if (line.startsWith('data:')) {
      const data = line.slice(5).replace(/^ /, '');
      length += data.length;
      if (length > 512 * 1024) throw new Error('A streaming event exceeded the size limit.');
      lines.push(data);
    }
  }
  if (lines.length) yield lines.join('\n');
}
