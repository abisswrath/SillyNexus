export type RunawayChannel = 'content' | 'reasoning';

/** Characters since the last sentence end or newline. */
export const RUN_LIMIT: Record<RunawayChannel, number> = { content: 1200, reasoning: 4000 };
/** Loop detection runs every LOOP_STEP new characters over the last LOOP_WINDOW characters. */
export const LOOP_STEP = 200;
export const LOOP_WINDOW = 8000;
export const LOOP_TAIL = 120;
export const LOOP_MIN_NONSPACE = 80;
export const LOOP_REPEATS = 4;
/** Thinking quotes the same line many times without being stuck. Only this many copies at irregular distances is a loop. */
export const LOOP_QUOTES = 12;

const ENDERS = new Set(['.', '!', '?', '…', '。', '！', '？', '\n']);
const LABEL: Record<RunawayChannel, string> = { content: 'the reply', reasoning: 'the reasoning' };

export class DegenerateOutputError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = 'DegenerateOutputError';
    this.reason = reason;
  }
}

export const DEGENERATE_MESSAGE = 'The reply turned into unreadable or repeated text, so it was stopped early. Nothing was saved; try again.';

interface ChannelState {
  run: number;
  buffer: string;
  since: number;
}

export interface RunawayGuard {
  /** Returns a reason when the channel has degenerated, otherwise null. */
  feed(channel: RunawayChannel, delta: string): string | null;
}

function loopReason(buffer: string, channel: RunawayChannel): string | null {
  const text = buffer.slice(-LOOP_WINDOW).toLowerCase().replace(/\s+/g, ' ');
  const tail = text.slice(-LOOP_TAIL);
  if (tail.replace(/ /g, '').length < LOOP_MIN_NONSPACE) return null;
  const found: number[] = [];
  for (let at = text.indexOf(tail); at !== -1; at = text.indexOf(tail, at + tail.length)) found.push(at);
  if (found.length < LOOP_REPEATS) return null;
  if (channel === 'reasoning' && found.length < LOOP_QUOTES) {
    // A stuck model repeats at a constant distance; a sheet row quoted while deciding does not.
    const last = found.slice(-LOOP_REPEATS);
    const gap = last[1]! - last[0]!;
    if (last.some((at, i) => i > 0 && at - last[i - 1]! !== gap)) return null;
  }
  return `the same passage repeated ${found.length} times in ${LABEL[channel]}`;
}

export function createRunawayGuard(): RunawayGuard {
  const state: Record<RunawayChannel, ChannelState> = {
    content: { run: 0, buffer: '', since: 0 },
    reasoning: { run: 0, buffer: '', since: 0 },
  };
  return {
    feed(channel, delta) {
      const s = state[channel];
      const limit = RUN_LIMIT[channel];
      for (let start = 0; start < delta.length; start += LOOP_STEP) {
        const piece = delta.slice(start, start + LOOP_STEP);
        for (const ch of piece) {
          if (ENDERS.has(ch)) s.run = 0;
          else if (++s.run > limit) return `${s.run.toLocaleString('en-US')} characters without punctuation in ${LABEL[channel]}`;
        }
        s.buffer += piece;
        if (s.buffer.length > LOOP_WINDOW * 2) s.buffer = s.buffer.slice(-LOOP_WINDOW);
        s.since += piece.length;
        if (s.since >= LOOP_STEP) {
          s.since = 0;
          const reason = loopReason(s.buffer, channel);
          if (reason) return reason;
        }
      }
      return null;
    },
  };
}

/** One-shot check for a complete, non-streamed reply. */
export function checkComplete(content: string, reasoning: string | null): string | null {
  const guard = createRunawayGuard();
  return guard.feed('content', content) ?? (reasoning ? guard.feed('reasoning', reasoning) : null);
}
