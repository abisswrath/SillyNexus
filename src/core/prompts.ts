import type { ChatBody, ChatMessage, Character, PlaySettings, CodexBaseEntry, CodexEntry, DiceResult, ProfileBase, Settings, Story, Turn } from './types.ts';
import { PARAGRAPH_BOUNDS, paragraphRange, defaultPlay } from './defaults.ts';
import { parseNarration } from './markdown.ts';
import { reasoningParameters } from './reasoning.ts';
import { providerParameter } from './providers.ts';
import { functionsOn, mechanicsOn, renderRecord, renderRules, renderSheetsBlock, toolCatalogue } from './mechanics/index.ts';
import { chapterAccount } from './mechanics/render.ts';

export function render(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (m, k: string) => (Object.hasOwn(vars, k) ? (vars[k] as string) : m));
}

type Profile = Pick<ProfileBase, 'name' | 'role' | 'appearance' | 'personality' | 'notes' | 'isPlayer'>;

/** Render the effective profile once, without an edit log. */
const PLAYER_LABEL: Record<PlaySettings['perspective'], (name: string) => string> = {
  first: (name) => `${name || 'The protagonist'} — the protagonist, played by the user ("I")`,
  second: (name) => `${name || 'You'} — the protagonist ("you")`,
  third: (name) => `${name || 'The protagonist'} — the protagonist, played by the user`,
};

export function describeProfiles(list: readonly Profile[], perspective: PlaySettings['perspective'] = 'second'): string {
  if (list.length === 0) return '(No characters defined.)';
  return list
    .map((c) => {
      const label = c.isPlayer ? PLAYER_LABEL[perspective](c.name) : `${c.name || 'Unnamed'}${c.role ? ` (${c.role})` : ''}`;
      const parts = [`- ${label}`];
      if (c.isPlayer && c.role) parts.push(`  Role: ${c.role}`);
      if (c.appearance.trim()) parts.push(`  Appearance: ${c.appearance.trim()}`);
      if (c.personality.trim()) parts.push(`  Personality: ${c.personality.trim()}`);
      if (c.notes.trim()) parts.push(`  Notes: ${c.notes.trim()}`);
      return parts.join('\n');
    })
    .join('\n');
}

export function describeCast(story: Story): string {
  return describeProfiles(story.cast, story.play?.perspective);
}

export function profilesOf(cast: readonly Character[]): ProfileBase[] {
  return cast.map((c) => ({ id: c.id, name: c.name, role: c.role, appearance: c.appearance, personality: c.personality, notes: c.notes, isPlayer: c.isPlayer }));
}

function pinnedBlock(e: CodexEntry): string {
  return `### ${e.title}\n${e.content.trim()}`;
}

/** How each entry renders in the system message: only pinned entries ride in full; there is no index. */
export function codexOf(codex: readonly CodexEntry[]): CodexBaseEntry[] {
  return codex.map((e) => ({ id: e.id, slug: e.slug, title: e.title, line: null, pinned: e.pinned ? pinnedBlock(e) : null }));
}

/** The oldest codex an undo, retry, rewind or swipe can still return to. */
export function stableCodex(story: Story): CodexEntry[] {
  return story.turns.slice(liveFrom(story)).find((t) => t.snapshot)?.snapshot?.codex ?? story.codex;
}

/** The codex rendered in the cached system message: the stored base, or (before the first generated turn) the stable codex. */
export function codexBaseOf(story: Story): CodexBaseEntry[] {
  return story.codexBase ?? codexOf(stableCodex(story));
}

/** Pinned-entry differences from the base, for the current state. */
export function codexChanges(story: Story): string {
  const base = codexBaseOf(story);
  const byId = new Map(base.map((b) => [b.id, b]));
  const pinned: string[] = [];
  for (const e of story.codex) {
    const b = byId.get(e.id);
    const pin = e.pinned ? pinnedBlock(e) : null;
    if (pin !== null && pin !== (b?.pinned ?? null)) pinned.push(pin);
  }
  const current = new Map(story.codex.map((e) => [e.id, e]));
  const removed = base.filter((b) => !current.has(b.id) && b.pinned !== null).map((b) => `${b.title} (${b.slug})`);
  const unpinned = base.filter((b) => b.pinned !== null && current.get(b.id)?.pinned === false).map((b) => b.title);
  return [
    removed.length ? `Removed from the codex: ${removed.join(', ')}` : '',
    pinned.length ? `Pinned codex entries, current text:\n${pinned.join('\n\n')}` : '',
    unpinned.length ? `No longer pinned: ${unpinned.join(', ')}` : '',
  ].filter(Boolean).join('\n');
}

function tidy(s: string): string {
  return s.replace(/\n{3,}/g, '\n\n').trim();
}

/** Lines that are only a template heading or rule, with nothing under them, are dropped with the empty state. */
const EMPTY_STATE = /^(?:-{3,}|#+[^\n]*|\s)*$/;

const MAX_TRIGGERED_CODEX_ENTRIES = 6;
const MAX_TRIGGERED_CODEX_CHARS = 4000;

/** Unpinned codex entries whose keywords appear in the recent turns or current input (zero extra LLM calls). */
export function triggeredCodexEntries(story: Story, currentInput: string | null = null): CodexEntry[] {
  const candidates = story.codex.filter((e) => !e.pinned && e.keywords?.length && e.content.trim());
  if (!candidates.length) return [];
  const recent = [
    ...story.turns.slice(-3).flatMap((t) => [t.input, t.narration]),
    currentInput ?? '',
  ].join('\n').toLowerCase();
  if (!recent.trim()) return [];
  const matched: CodexEntry[] = [];
  let chars = 0;
  for (const e of candidates) {
    if (matched.length >= MAX_TRIGGERED_CODEX_ENTRIES) break;
    const hit = e.keywords!.some((kw) => {
      const k = kw.trim().toLowerCase();
      if (!k) return false;
      const escaped = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escaped}(?:$|[^\\p{L}\\p{N}_])`, 'iu').test(recent);
    });
    if (!hit) continue;
    const blockLen = e.title.length + e.content.length + 12;
    if (matched.length > 0 && chars + blockLen > MAX_TRIGGERED_CODEX_CHARS) continue;
    matched.push(e);
    chars += blockLen;
  }
  return matched;
}

/**
 * Volatile per-turn state, only ever appended to the final user message. A custom template without {{codex}} gets
 * the codex changes after the block. Nothing is sent when there is nothing to report.
 */
export function buildStateBlock(story: Story, currentInput: string | null = null): string {
  const changes = codexChanges(story);
  const triggered = triggeredCodexEntries(story, currentInput);
  const triggeredText = triggered.length
    ? `Triggered lorebook entries:\n${triggered.map((e) => pinnedBlock(e)).join('\n\n')}`
    : '';
  const codex = [changes, triggeredText].filter(Boolean).join('\n\n');
  if (!codex) return '';
  const template = story.prompts.state;
  const block = tidy(render(template, { cast: '', codex }));
  const out = tidy([block, template.includes('{{codex}}') ? '' : codex].filter(Boolean).join('\n\n'));
  return EMPTY_STATE.test(out) ? '' : out;
}

const CAST_POINTER = '(see the character profiles in this message)';

export function narrativePreferences(story: Story, autonomous = false): string {
  const p = story.play ?? defaultPlay(false);
  const tense = p.tense ?? 'present';
  const perspectives = {
    first: `Narrate in first person, ${tense} tense, from the protagonist's viewpoint ("I").`,
    second: `Narrate in second person, ${tense} tense, addressing the protagonist as "you".`,
    third: `Narrate in third person, ${tense} tense. Refer to the protagonist by name, or by the pronouns the story establishes; never as "you".`,
  };
  const controls = {
    directed: 'The user plays the protagonist and directs them: control of the protagonist excludes you. Fully narrate their intended actions, dialogue and thoughts with natural connective detail. Do not add significant decisions or commitments beyond the user\'s direction.',
    free: 'You also play the protagonist (control includes the protagonist) as an active character: write their actions, dialogue, thoughts, emotions and decisions, consistent with their personality, the user\'s directions and the story\'s rules, also when continuing.',
    own: 'The user plays the protagonist and writes their part of the story: control of the protagonist excludes you. The user\'s message is already part of the story exactly as written. Do not retell, quote, paraphrase or summarize it, even where other instructions ask you to bring the user\'s action onto the page. Continue from where it ends with how the world and the other characters respond. Never write the protagonist\'s actions, dialogue, thoughts or feelings.',
    player: 'The user plays the protagonist: control of the protagonist excludes you. Write only the protagonist actions and dialogue the user explicitly gives. Leave every other choice, thought and reaction of the protagonist to the user, without prompting for them; describe how the world and other characters respond.',
  };
  return render(story.prompts.control, {
    perspective: perspectives[p.perspective],
    protagonistControl: controls[autonomous ? 'free' : p.protagonistControl],
    responseLength: `Narration length: write ${paragraphRange(p.responseLength)} paragraphs of new prose, separated by blank lines. On Continue count only the new passage. This budget is for narration, not reasoning, System notices or a direct OOC answer.`,
  }).trim();
}

/**
 * The cached prefix, in layers: System prompt (universal principles), Storyteller prompt (style), narrative
 * preferences, story context, current character profiles, pinned reference, chapter memory. Editing a profile
 * deliberately changes this prefix: sending an old profile alongside a correction is worse than a cache miss.
 */
export function buildSystem(story: Story, autonomous = false): string {
  const parts: string[] = [story.prompts.system.trim(), story.prompts.narrator.trim()];
  parts.push(narrativePreferences(story, autonomous));
  parts.push(
    render(story.prompts.context, {
      title: story.title,
      premise: story.premise,
      cast: CAST_POINTER,
    }).trim(),
  );
  if (story.cast.length) parts.push(render(story.prompts.characters, { profiles: describeCast(story) }).trim());
  // An entry that is unpinned or deleted leaves the request at once; its stored base text is not resent.
  const stillPinned = new Set(story.codex.filter((e) => e.pinned).map((e) => e.id));
  const pinnedBase = codexBaseOf(story).flatMap((b) => (b.pinned !== null && stillPinned.has(b.id) ? [b.pinned] : [])).join('\n\n');
  if (pinnedBase) parts.push(tidy(render(story.prompts.codex, { pinned: pinnedBase })));
  if (mechanicsOn(story)) parts.push(renderRules(story.mechanics.settings, story.prompts));
  if (story.chapters.length) {
    const chapters = story.chapters.map((c, i) => `### Chapter ${i + 1}: ${c.title}\n${chapterAccount(c, mechanicsOn(story))}`).join('\n\n');
    parts.push(render(story.prompts.memory, { chapters }).trim());
  }
  return parts.filter(Boolean).join('\n\n');
}

export function userText(story: Story, input: string | null): string {
  return input === null ? render(story.prompts.opening, {}) : render(story.prompts.turn, { input });
}

/** Index of the first turn not covered by a frozen chapter. */
export function liveFrom(story: Story): number {
  return story.chapters.reduce((m, c) => Math.max(m, c.toTurn), 0);
}

/** Turns still sent verbatim: those after the last frozen chapter, then the history limit. */
export function historyTurns(story: Story, limit: number): Turn[] {
  const live = story.turns.slice(liveFrom(story));
  return limit > 0 ? live.slice(-limit) : live;
}

export type SheetsTail = ReturnType<typeof renderSheetsBlock>;
export type BuildResult = { ok: true; body: ChatBody; sheets?: SheetsTail } | { ok: false; reason: string };

function sheetsTail(story: Story): SheetsTail | undefined {
  return mechanicsOn(story) ? renderSheetsBlock(story.mechanics, story.prompts) : undefined;
}

function previousOverrun(story: Story, max: number): string {
  const last = story.turns.at(-1);
  // An authored opening, a direct OOC exchange or a reply built up through Extend is not an overlong single passage.
  if (!last?.narration || last.source !== 'api' || /^\s*\[OOC:/i.test(last.input)
    || last.rounds.filter(r => r.purpose !== 'media' && !r.toolCalls).length !== 1) return '';
  const count = parseNarration(last.narration).filter(b => b.kind === 'paragraph').length;
  return count > max ? `Previous passage: ${count} prose paragraphs. ` : '';
}

export function outputReminder(story: Story): string {
  const length = story.play?.responseLength ?? 'medium';
  const max = PARAGRAPH_BOUNDS[length][1];
  const template = story.prompts.reminder;
  return render(template, {
    paragraphRange: paragraphRange(length), paragraphMax: String(max),
    previousOverrun: template.includes('{{previousOverrun}}') ? previousOverrun(story, max) : '',
  }).trim();
}

export function closingParts(story: Story, playerRolls?: readonly DiceResult[], sheets = sheetsTail(story), currentInput: string | null = null): string[] {
  return [buildStateBlock(story, currentInput), sheets?.text ?? '', sheets ? renderRecord([], playerRolls, story.prompts) : '', outputReminder(story)].filter(Boolean);
}

function turnRecord(story: Story, turn: Turn): string {
  return mechanicsOn(story) ? renderRecord(turn.receipts, turn.playerRolls, story.prompts) : '';
}

/**
 * Builds the exact chat body for a pending turn (action input, or null for an opening).
 * Layout: [system: stable] → history (append-only) → [user: turn + volatile state].
 */
export function buildRequest(story: Story, settings: Settings, input: string | null, options: { playerRolls?: readonly DiceResult[]; continue?: boolean; advance?: string } = {}): BuildResult {
  const model = (story.play?.model || settings.model).trim();
  if (!model) return { ok: false, reason: 'Set a model ID in Settings first.' };
  if (!story.prompts.turn.includes('{{input}}')) {
    return { ok: false, reason: 'The turn template must contain {{input}}.' };
  }
  const autonomous = options.advance !== undefined;
  if (autonomous && !options.advance?.trim()) return { ok: false, reason: 'Set a Continue request in Custom prompts before using Continue.' };
  const messages: ChatMessage[] = [{ role: 'system', content: buildSystem(story, autonomous) }];
  const appendUser = (content: string) => {
    const previous = messages.at(-1);
    // A deleted reply leaves consecutive player inputs. Keep both without inventing an assistant turn.
    if (previous?.role === 'user') previous.content += `\n\n${content}`;
    else messages.push({ role: 'user', content });
  };
  for (const t of historyTurns(story, settings.historyLimit)) {
    const text = t.kind === 'continue' ? t.input : userText(story, t.kind === 'opening' ? null : t.input);
    const record = turnRecord(story, t);
    appendUser(record ? [text, record].filter(Boolean).join('\n\n') : text);
    if (t.narration) messages.push({ role: 'assistant', content: t.narration });
  }
  const sheets = sheetsTail(story);
  const newest = options.advance ?? (options.continue ? story.prompts.continue : userText(story, input));
  appendUser([newest, ...closingParts(story, options.playerRolls, sheets, input)].filter(Boolean).join('\n\n'));
  const body: ChatBody = { model, messages };
  const inherits = !story.play?.model?.trim();
  const ownReasoning = story.play?.reasoning;
  const reasoningChoice = ownReasoning ?? (inherits ? settings.reasoning : undefined);
  const reasoning = reasoningParameters(reasoningChoice, model, settings.baseUrl);
  if (!reasoning.ok) {
    return ownReasoning || !reasoningChoice
      ? reasoning
      : { ok: false, reason: 'The default reasoning in Settings belongs to another model or connection. Choose it again in Settings or reset it to Provider default.' };
  }
  Object.assign(body, reasoning.params);
  const ownProvider = story.play?.provider;
  const providerChoice = ownProvider === null ? undefined : ownProvider ?? (inherits ? settings.provider : undefined);
  const fixed = providerParameter(providerChoice, model, settings.baseUrl, functionsOn(story) ? toolCatalogue(story.mechanics.settings, story.mechanics.customFunctions) : undefined);
  if (!fixed.ok) {
    return ownProvider || !providerChoice
      ? fixed
      : { ok: false, reason: 'The default provider in Settings belongs to another model or connection. Choose it again in Settings or switch it to Auto.' };
  }
  Object.assign(body, fixed.params);
  if (story.play?.streaming !== false) {
    body.stream = true;
    if (settings.includeUsage) body.stream_options = { include_usage: true };
  }
  const temp = (story.play?.temperature || settings.temperature).trim();
  if (temp !== '' && Number.isFinite(Number(temp))) body.temperature = Number(temp);
  const max = (story.play?.maxTokens || settings.maxTokens).trim();
  if (max !== '' && Number.isInteger(Number(max)) && Number(max) > 0) body.max_tokens = Number(max);
  if (settings.includeUsage) body.include_usage = true;
  return { ok: true, body, ...(sheets ? { sheets } : {}) };
}

export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Volatile sheets/results do not change this hash; model, system rules, catalogue and choice do. */
export function prefixHash(body: ChatBody): string {
  const sys = body.messages[0];
  return fnv1a(JSON.stringify({ model: body.model, system: sys && sys.role === 'system' ? sys.content : null, tools: body.tools, tool_choice: body.tool_choice }));
}

/** Where `body` first departs from `prev`, in cache order. "identical" when byte-equal. */
export function firstDiff(prev: ChatBody, body: ChatBody): string {
  if (prev.model !== body.model) return 'model';
  const n = Math.max(prev.messages.length, body.messages.length);
  for (let i = 0; i < n; i++) {
    if (i === 1) {
      if (JSON.stringify(prev.tools) !== JSON.stringify(body.tools)) return 'tools';
      if (prev.tool_choice !== body.tool_choice) return 'tool_choice';
    }
    const a = prev.messages[i];
    const b = body.messages[i];
    if (!a || !b) return `messages[${i}] (${a ? 'removed' : 'added'})`;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (a.role !== b.role) return `messages[${i}].role`;
    if (JSON.stringify(a.content) === JSON.stringify(b.content)) {
      const field = [...new Set([...Object.keys(a), ...Object.keys(b)])].find((k) =>
        JSON.stringify(Reflect.get(a, k)) !== JSON.stringify(Reflect.get(b, k)));
      return `messages[${i}].${field ?? b.role}`;
    }
    const ac = typeof a.content === 'string' ? a.content : JSON.stringify(a.content) ?? '';
    const bc = typeof b.content === 'string' ? b.content : JSON.stringify(b.content) ?? '';
    let c = 0;
    while (c < ac.length && c < bc.length && ac[c] === bc[c]) c++;
    return `messages[${i}].${b.role} content @${c}`;
  }
  return [...new Set([...Object.keys(prev), ...Object.keys(body)])].find((k) =>
    JSON.stringify(Reflect.get(prev, k)) !== JSON.stringify(Reflect.get(body, k))) ?? 'identical';
}

export const estimateTokens = (s: string): number => Math.ceil(s.length / 4);

/** Live turns (not yet in a chapter) rendered as plain text for the summary prompt. */
export function summaryTurnsText(story: Story, from: number = liveFrom(story), to: number = story.turns.length): string {
  return story.turns
    .slice(from, to)
    .map((t, i) => {
      const director = t.kind === 'action' && t.input ? ` Director: ${t.input}` : '';
      const narration = t.narration ? `${director ? '\n' : ' '}Narration: ${t.narration}` : '';
      return [`[${from + i + 1}]${director}${narration}`, turnRecord(story, t)].filter(Boolean).join('\n');
    })
    .join('\n\n');
}

/** Summary of every live turn with the narration model, for diagnostics scripts. Chapter packaging uses chapters.ts. */
export function buildSummaryRequest(story: Story, settings: Settings): BuildResult {
  const model = settings.model.trim();
  if (!model) return { ok: false, reason: 'Set a model ID in Settings first.' };
  const from = liveFrom(story);
  const count = story.turns.length - from;
  if (count <= 0) return { ok: false, reason: 'There are no new turns to summarize.' };
  const vars = { turns: summaryTurnsText(story), fromTurn: String(from + 1), toTurn: String(story.turns.length), maxWords: String(Math.round(count * 15)), previousChapter: '(none)' };
  const body: ChatBody = { model, messages: [{ role: 'user', content: render(story.prompts.summary, vars) }] };
  const max = settings.maxTokens.trim();
  if (max !== '' && Number.isInteger(Number(max)) && Number(max) > 0) body.max_tokens = Number(max);
  if (settings.includeUsage) body.include_usage = true;
  return { ok: true, body };
}
