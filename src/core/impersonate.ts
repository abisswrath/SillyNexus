import type { ChatBody, Settings, Story } from './types.ts';
import type { RunRequest, Transport } from './runTurn.ts';
import { defaultPlay } from './defaults.ts';
import { cleanLanguage } from './playStyle.ts';
import { buildHistoryPrefix, buildStateBlock, finalizeChatBody, sheetsBlock } from './prompts.ts';
import { selectSceneSheets } from './sheets.ts';
import { requestUsd } from './spend.ts';

export const IMPERSONATE_OPTION_COUNT = 3;

export interface ImpersonateOption {
  label: string;
  text: string;
}

export interface ImpersonateProgress {
  phase: 'thinking' | 'drafting';
  options: ImpersonateOption[];
}

export type ImpersonateBuildResult =
  | { ok: true; body: ChatBody }
  | { ok: false; reason: string };

export type ImpersonateResult =
  | {
      ok: true;
      options: ImpersonateOption[];
      raw: string;
      reasoning: string | null;
      request: RunRequest;
      body: ChatBody;
      costUsd: number | null;
    }
  | { ok: false; aborted: true; requests: RunRequest[]; inFlight: boolean }
  | { ok: false; aborted: false; message: string; requests: RunRequest[] };

const NOTES_BLOCK = /\s*<(notes|hidden)>[\s\S]*?<\/\1>\s*/gi;
const NOTES_OPEN = /\s*<(?:notes|hidden)>[\s\S]*$/i;
const CODE_FENCE = /^\s*```[a-z0-9_-]*\s*\n([\s\S]*?)\n?\s*```\s*$/i;
const OPTION_CLOSED = /<option(?:\s+([^>]*))?>([\s\S]*?)<\/option>/gi;
const OPTION_OPEN = /<option(?:\s+([^>]*))?>([\s\S]+)$/i;
const LABEL_ATTR = /\blabel\s*=\s*(?:"([^"]*)"|'([^']*)')/i;

function cleanLabel(raw: string | undefined, fallback: string): string {
  const s = (raw ?? '')
    .replace(/^[\s"'`[\](:*\-—–]+/, '')
    .replace(/[\s"'`[\]):*\-—–]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s) return fallback;
  return s.length > 32 ? `${s.slice(0, 31).trimEnd()}…` : s;
}

function cleanText(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripNotesAndFences(raw: string): string {
  let out = raw.replace(NOTES_BLOCK, '\n').replace(NOTES_OPEN, '').trim();
  const fenced = CODE_FENCE.exec(out);
  if (fenced?.[1]) out = fenced[1].trim();
  return out;
}

function finalizeOptions(rawList: Array<{ label?: string; text: string }>, singleFallback = false): ImpersonateOption[] {
  const seen = new Set<string>();
  const out: ImpersonateOption[] = [];
  for (const item of rawList) {
    const text = cleanText(item.text);
    if (!text) continue;
    const key = text.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);
    const fallback = singleFallback ? 'Suggestion' : `Option ${out.length + 1}`;
    out.push({ label: cleanLabel(item.label, fallback), text });
    if (out.length >= IMPERSONATE_OPTION_COUNT) break;
  }
  return out;
}

function parseJsonFallback(text: string): Array<{ label?: string; text: string }> {
  const start = text.search(/[[{]/);
  if (start < 0) return [];
  const open = text[start];
  const close = open === '[' ? ']' : '}';
  const end = text.lastIndexOf(close);
  if (end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? (['options', 'suggestions', 'choices', 'prompts']
          .map((k) => (parsed as Record<string, unknown>)[k])
          .find(Array.isArray) ?? [])
      : [];
  const out: Array<{ label?: string; text: string }> = [];
  for (const entry of list) {
    if (typeof entry === 'string') {
      out.push({ text: entry });
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const r = entry as Record<string, unknown>;
      const t = r.text ?? r.prompt ?? r.action ?? r.content ?? r.message;
      const l = r.label ?? r.title ?? r.tone ?? r.angle;
      if (typeof t === 'string') out.push({ label: typeof l === 'string' ? l : undefined, text: t });
    }
  }
  return out;
}

function extractLeadingLabel(body: string): { label?: string; text: string } {
  const bold = /^\*\*([^*\n]{1,32})\*\*\s*[:\-—–]?\s+([\s\S]+)$/.exec(body);
  if (bold?.[1] && bold[2] && !bold[1].includes('"')) return { label: bold[1], text: bold[2] };
  const halfBold = /^([^*\n]{1,32}?)\s*[:\-—–]?\*\*\s*[:\-—–]?\s+([\s\S]+)$/.exec(body);
  if (halfBold?.[1] && halfBold[2] && !halfBold[1].includes('"')) return { label: halfBold[1], text: halfBold[2] };
  const bracket = /^\[([^\]\n]{1,32})\]\s*[:\-—–]?\s*([\s\S]+)$/.exec(body);
  if (bracket?.[1] && bracket[2] && !bracket[1].includes('"')) return { label: bracket[1], text: bracket[2] };
  const colon = /^([A-Za-z][A-Za-z0-9 /&'-]{1,26}):\s+([\s\S]+)$/.exec(body);
  if (colon?.[1] && colon[2] && !colon[1].includes('"') && colon[1].split(/\s+/).length <= 3) {
    return { label: colon[1], text: colon[2] };
  }
  return { text: body };
}

function parseNumberedFallback(text: string): Array<{ label?: string; text: string }> {
  const lines = text.split('\n');
  const blocks: string[] = [];
  let current: string[] | null = null;
  const startRe = /^(?:\*\*)?(?:Option\s+)?([1-9])(?:[.):]|\s*[-—–])(?:\*\*)?\s+(.*)$/i;
  for (const line of lines) {
    const m = startRe.exec(line.trim());
    if (m) {
      if (current) blocks.push(current.join('\n').trim());
      current = [m[2] ?? ''];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) blocks.push(current.join('\n').trim());
  if (blocks.length < 2) return [];
  return blocks.map(extractLeadingLabel);
}

/**
 * Extracts up to 3 protagonist prompt suggestions from a model reply.
 * Primary format is `<option label="...">...</option>`; gracefully falls back to JSON, numbered lists,
 * or a single plain reply when a model ignores XML formatting.
 * With `partial: true`, only complete closed `<option>` tags are returned (safe while streaming).
 */
export function parseImpersonateOptions(raw: string, opts: { partial?: boolean } = {}): ImpersonateOption[] {
  const cleaned = stripNotesAndFences(raw);
  if (!cleaned) return [];

  const tagged: Array<{ label?: string; text: string }> = [];
  let lastEnd = 0;
  OPTION_CLOSED.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = OPTION_CLOSED.exec(cleaned)) !== null) {
    const attr = m[1] ? LABEL_ATTR.exec(m[1]) : null;
    tagged.push({ label: attr?.[1] ?? attr?.[2], text: m[2] ?? '' });
    lastEnd = OPTION_CLOSED.lastIndex;
  }
  if (opts.partial) return finalizeOptions(tagged);

  // If output hit max_tokens inside the final <option>, salvage the unfinished block rather than dropping it.
  if (tagged.length < IMPERSONATE_OPTION_COUNT) {
    const tail = cleaned.slice(lastEnd);
    const open = OPTION_OPEN.exec(tail);
    if (open?.[2]) {
      const attr = open[1] ? LABEL_ATTR.exec(open[1]) : null;
      const body = open[2].replace(/<\/?(?:option|notes|hidden)?[a-z]*$/i, '');
      tagged.push({ label: attr?.[1] ?? attr?.[2], text: body });
    }
  }
  if (tagged.length) return finalizeOptions(tagged);

  const fromJson = parseJsonFallback(cleaned);
  if (fromJson.length) return finalizeOptions(fromJson);

  const fromNumbered = parseNumberedFallback(cleaned);
  if (fromNumbered.length) return finalizeOptions(fromNumbered);

  // Strip stray empty tags before accepting a plain-text fallback.
  const plain = cleaned.replace(/<\/?option(?:\s+[^>]*)?>/gi, '').trim();
  if (!plain) return [];
  return finalizeOptions([{ text: plain }], true);
}

/** Tailored framing appended to the volatile Impersonate user message (never mutates the cached system prefix). */
export function impersonateStyleCue(story: Story): string {
  const play = story.play ?? defaultPlay(false);
  const tense = play.tense ?? 'present';
  const player = story.cast.find((c) => c.isPlayer);
  const name = player?.name.trim();
  const perspectiveLabel = play.perspective === 'first' ? 'first person ("I")' : play.perspective === 'third' ? 'third person' : 'second person';
  const parts: string[] = [];
  if (name) parts.push(`Protagonist: ${name}.`);
  switch (play.protagonistControl) {
    case 'own':
      parts.push(`Style: write each option as finished protagonist prose ready to post directly into the story (${perspectiveLabel}, ${tense} tense).`);
      break;
    case 'player':
      parts.push('Style: write each option as a concise protagonist action or spoken line.');
      break;
    case 'free':
      parts.push('Style: write each option as a clear direction, action or spoken line to steer the protagonist and the scene.');
      break;
    default:
      parts.push('Style: write each option as a player message saying what the protagonist does or says next (with direct spoken dialogue in double quotes when natural).');
      break;
  }
  const language = cleanLanguage(play.language);
  if (language) parts.push(`Write all options and labels in ${language}.`);
  return parts.join(' ');
}

/**
 * Builds the chat request for Impersonate while keeping `[system + history]` byte-identical
 * to `buildRequest`, so prompt caching stays warm before and after Impersonate.
 */
export function buildImpersonateRequest(story: Story, settings: Settings): ImpersonateBuildResult {
  if (!story.turns.length) return { ok: false, reason: 'Begin the story before using Impersonate.' };
  const prompt = story.prompts.impersonate.trim();
  if (!prompt) return { ok: false, reason: 'Set an Impersonate request in Custom prompts before using Impersonate.' };
  const { messages, appendUser } = buildHistoryPrefix(story, settings);
  const sceneSheets = story.sheets?.settings.enabled ? selectSceneSheets(story, '') : undefined;
  appendUser([
    buildStateBlock(story),
    sheetsBlock(story, sceneSheets),
    prompt,
    impersonateStyleCue(story),
  ].filter(Boolean).join('\n\n'));
  return finalizeChatBody(story, settings, messages);
}

/**
 * Requests 3 editable protagonist action suggestions without mutating the story or executing tools.
 */
export async function runImpersonate(
  story: Story,
  settings: Settings,
  transport: Transport,
  opts: { signal?: AbortSignal; onProgress?: (progress: ImpersonateProgress) => void } = {},
): Promise<ImpersonateResult> {
  const built = buildImpersonateRequest(story, settings);
  if (!built.ok) return { ok: false, aborted: false, message: built.reason, requests: [] };

  let content = '';
  let reasoning = '';
  const response = await transport(built.body, opts.signal, (delta) => {
    if (delta.reasoning) reasoning += delta.reasoning;
    if (delta.content) content += delta.content;
    if (opts.onProgress) {
      opts.onProgress({
        phase: content.trim() ? 'drafting' : 'thinking',
        options: parseImpersonateOptions(content, { partial: true }),
      });
    }
  });

  if ('aborted' in response) {
    const requests: RunRequest[] = response.accounting
      ? [{ body: built.body, response: { ok: false, error: { code: 'aborted', message: 'Impersonate cancelled.' }, accounting: response.accounting } }]
      : [];
    return { ok: false, aborted: true, requests, inFlight: !response.accounting };
  }

  const req: RunRequest = { body: built.body, response };
  if (!response.ok) {
    return { ok: false, aborted: false, message: response.error.message, requests: [req] };
  }

  const options = parseImpersonateOptions(response.content);
  if (!options.length) {
    return {
      ok: false,
      aborted: false,
      message: 'The model did not return any usable suggestions. Try again.',
      requests: [req],
    };
  }

  return {
    ok: true,
    options,
    raw: response.content,
    reasoning: response.reasoning ?? (reasoning || null),
    request: req,
    body: built.body,
    costUsd: requestUsd(req),
  };
}
